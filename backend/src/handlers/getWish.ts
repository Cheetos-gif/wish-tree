import type { APIGatewayProxyHandler } from 'aws-lambda';
import { notImplemented } from '../lib/http';

// TODO: Public: fetch one wish; never expose the original image key.
export const handler: APIGatewayProxyHandler = async () => notImplemented('getWish');
