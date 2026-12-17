import type { APIGatewayProxyHandler } from 'aws-lambda';
import { notImplemented } from '../lib/http';

// TODO: NGO only: move PendingReview -> Open.
export const handler: APIGatewayProxyHandler = async () => notImplemented('approveWish');
