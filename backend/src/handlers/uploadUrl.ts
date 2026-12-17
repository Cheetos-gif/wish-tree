import type { APIGatewayProxyHandler } from 'aws-lambda';
import { notImplemented } from '../lib/http';

// TODO: NGO only: return a presigned PUT URL for the private letters bucket (letters/ prefix).
export const handler: APIGatewayProxyHandler = async () => notImplemented('uploadUrl');
