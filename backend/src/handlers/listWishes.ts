import type { APIGatewayProxyHandler } from 'aws-lambda';
import { notImplemented } from '../lib/http';

// TODO: Public: query the status+city GSI (default status=Open); paginate.
export const handler: APIGatewayProxyHandler = async () => notImplemented('listWishes');
