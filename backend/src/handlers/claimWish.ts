import type { APIGatewayProxyHandler } from 'aws-lambda';
import { notImplemented } from '../lib/http';

// TODO: Donor only: conditionally move Open -> Claimed and set donorId.
export const handler: APIGatewayProxyHandler = async () => notImplemented('claimWish');
