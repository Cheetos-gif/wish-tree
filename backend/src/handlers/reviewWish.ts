import type { APIGatewayProxyHandler } from 'aws-lambda';
import { notImplemented } from '../lib/http';

// TODO: NGO only: let staff edit extracted fields of a PendingReview wish.
export const handler: APIGatewayProxyHandler = async () => notImplemented('reviewWish');
