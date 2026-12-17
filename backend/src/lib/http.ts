import type { APIGatewayProxyResult } from 'aws-lambda';

export const json = (statusCode: number, body: unknown): APIGatewayProxyResult => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const notImplemented = (name: string): APIGatewayProxyResult =>
  json(501, { message: `${name}: not implemented` });
