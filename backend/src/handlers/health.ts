import type { APIGatewayProxyHandler } from 'aws-lambda';
import { json } from '../lib/http';

export const handler: APIGatewayProxyHandler = async () =>
  json(200, { status: 'ok', service: 'wish-tree', time: new Date().toISOString() });
