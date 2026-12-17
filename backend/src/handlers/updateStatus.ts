import type { APIGatewayProxyHandler } from 'aws-lambda';
import { notImplemented } from '../lib/http';

// TODO: NGO only: Claimed -> GiftReceived -> Delivered; thank-you note upload; SES email to donor on Delivered.
export const handler: APIGatewayProxyHandler = async () => notImplemented('updateStatus');
