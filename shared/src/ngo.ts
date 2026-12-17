/** DynamoDB table: NGOs. */
export interface NGO {
  ngoId: string;
  name: string;
  city: string;
  contactEmail: string;
  /** Delivery address donors ship gifts to. */
  address: string;
  createdAt: string;
}
