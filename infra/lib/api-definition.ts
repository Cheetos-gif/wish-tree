import { readFileSync } from 'node:fs';
import { Stack, type aws_lambda as lambda } from 'aws-cdk-lib';
import { parse } from 'yaml';

/** HTTP methods an OpenAPI path item can hold. */
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head'] as const;

type Json = Record<string, unknown>;

export interface ApiDefinitionOptions {
  /** Path to openapi/openapi.yaml, the single source of truth for routes. */
  specPath: string;
  /** Lambda per operationId. Every operation in the spec must have one. */
  functions: Record<string, lambda.IFunction>;
  /** Cognito user pool ARN for the authorizer. */
  userPoolArn: string;
  /** Origin allowed by CORS (the frontend). */
  allowOrigin: string;
}

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Loads the OpenAPI spec and adds what API Gateway needs to import it:
 * Lambda proxy integrations, the Cognito authorizer, request validation,
 * CORS preflight and error responses in the spec's Error shape.
 *
 * API Gateway imports OpenAPI 3.0, so the spec stays inside the 3.0 feature set
 * and is relabelled 3.0.1 here. Shared `components/parameters` and
 * `components/responses` are inlined because API Gateway only resolves schema refs.
 */
export function buildApiDefinition(stack: Stack, opts: ApiDefinitionOptions): Json {
  const spec = parse(readFileSync(opts.specPath, 'utf8')) as Json;
  const components = (spec.components ?? {}) as Json;
  const inline = (kind: 'parameters' | 'responses', node: unknown): unknown => {
    if (!isObject(node) || typeof node.$ref !== 'string') return node;
    const prefix = `#/components/${kind}/`;
    if (!node.$ref.startsWith(prefix)) return node;
    const target = (components[kind] as Json | undefined)?.[node.$ref.slice(prefix.length)];
    if (!target) throw new Error(`Unresolved ${node.$ref} in ${opts.specPath}`);
    return structuredClone(target);
  };

  const corsHeaders = {
    'Access-Control-Allow-Origin': `'${opts.allowOrigin}'`,
    'Access-Control-Allow-Headers': "'Content-Type,Authorization'",
    'Access-Control-Allow-Methods': "'GET,POST,PUT,PATCH,DELETE,OPTIONS'",
  };
  const used = new Set<string>();
  const paths = spec.paths as Record<string, Json>;

  for (const [route, item] of Object.entries(paths)) {
    const shared = ((item.parameters as unknown[] | undefined) ?? []).map((p) =>
      inline('parameters', p),
    );
    delete item.parameters;

    for (const method of METHODS) {
      const op = item[method];
      if (!isObject(op)) continue;
      const id = op.operationId;
      const fn = typeof id === 'string' ? opts.functions[id] : undefined;
      if (!fn) throw new Error(`No Lambda for ${method.toUpperCase()} ${route} (${String(id)})`);
      used.add(id as string);

      const params = [...shared, ...((op.parameters as unknown[] | undefined) ?? [])].map((p) =>
        inline('parameters', p),
      );
      if (params.length) op.parameters = params;
      const responses = op.responses as Json;
      for (const code of Object.keys(responses))
        responses[code] = inline('responses', responses[code]);

      if (params.length || op.requestBody) op['x-amazon-apigateway-request-validator'] = 'all';
      op['x-amazon-apigateway-integration'] = {
        type: 'aws_proxy',
        httpMethod: 'POST',
        passthroughBehavior: 'when_no_match',
        uri: `arn:${stack.partition}:apigateway:${stack.region}:lambda:path/2015-03-31/functions/${fn.functionArn}/invocations`,
      };
    }

    // CORS preflight answered by API Gateway itself.
    item.options = {
      summary: 'CORS preflight',
      security: [],
      ...(shared.length ? { parameters: shared } : {}),
      responses: {
        '204': {
          description: 'CORS preflight',
          headers: Object.fromEntries(
            Object.keys(corsHeaders).map((h) => [h, { schema: { type: 'string' } }]),
          ),
        },
      },
      'x-amazon-apigateway-integration': {
        type: 'mock',
        requestTemplates: { 'application/json': '{"statusCode": 204}' },
        passthroughBehavior: 'when_no_match',
        responses: {
          default: {
            statusCode: '204',
            responseParameters: Object.fromEntries(
              Object.entries(corsHeaders).map(([h, v]) => [`method.response.header.${h}`, v]),
            ),
          },
        },
      },
    };
  }

  const unused = Object.keys(opts.functions).filter((id) => !used.has(id));
  if (unused.length) throw new Error(`Lambdas without a route in the spec: ${unused.join(', ')}`);

  delete spec.servers; // the stage provides the base path
  delete components.parameters;
  delete components.responses;
  components.securitySchemes = {
    cognito: {
      type: 'apiKey',
      name: 'Authorization',
      in: 'header',
      'x-amazon-apigateway-authtype': 'cognito_user_pools',
      'x-amazon-apigateway-authorizer': {
        type: 'cognito_user_pools',
        providerARNs: [opts.userPoolArn],
      },
    },
  };

  // Errors raised by API Gateway itself use the same shape as the Lambdas' errors.
  const corsResponseHeaders = Object.fromEntries(
    Object.entries(corsHeaders).map(([h, v]) => [`gatewayresponse.header.${h}`, v]),
  );
  const gatewayError = (statusCode: string, code: string, message: string) => ({
    statusCode,
    responseParameters: corsResponseHeaders,
    responseTemplates: {
      'application/json': JSON.stringify({ error: { code, message } }),
    },
  });

  return {
    ...spec,
    openapi: '3.0.1',
    'x-amazon-apigateway-request-validators': {
      all: { validateRequestBody: true, validateRequestParameters: true },
    },
    'x-amazon-apigateway-gateway-responses': {
      BAD_REQUEST_BODY: gatewayError('400', 'validation_error', 'The request body is not valid.'),
      BAD_REQUEST_PARAMETERS: gatewayError(
        '400',
        'validation_error',
        'A required parameter is missing or not valid.',
      ),
      UNAUTHORIZED: gatewayError('401', 'unauthorized', 'Sign in first.'),
      ACCESS_DENIED: gatewayError('403', 'forbidden', "Your account can't do this."),
      MISSING_AUTHENTICATION_TOKEN: gatewayError('404', 'not_found', 'No such route.'),
      THROTTLED: gatewayError('429', 'too_many_requests', 'Too many requests. Try again shortly.'),
      // Anything else (payload too large, ...) keeps API Gateway's own status and body.
      DEFAULT_4XX: { responseParameters: corsResponseHeaders },
      DEFAULT_5XX: { responseParameters: corsResponseHeaders },
    },
  };
}
