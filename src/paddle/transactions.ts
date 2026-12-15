// Catalog, customers, transactions and adjustments.

import type {
  Adjustment,
  ItemInput,
  PaddleEntity,
  PaddleList,
  Price,
  Transaction,
} from "../shared/paddle-types";
import { HttpError } from "../errors";
import { paddle, paddleListAll, query } from "./client";

export function listPrices(): Promise<Price[]> {
  return paddleListAll<Price>("/prices?status=active&include=product&per_page=200");
}

// ---------- customers ----------

/** Manually-collected (invoice) transactions need a named customer and a complete address. */
const INVOICE_CUSTOMER_NAME = "Paddle Testing Customer";
const INVOICE_ADDRESS = { region: "NY", city: "Astoria", first_line: "3811 Ditmars Blvd" };

interface Customer {
  id: string;
  name: string | null;
}
interface Address {
  id: string;
  country_code: string;
  first_line: string | null;
  city: string | null;
  region: string | null;
}

async function findOrCreateCustomer(email: string, requireName: boolean): Promise<string> {
  const found = (await paddle.get<PaddleList<Customer>>(`/customers?${query({ email })}`)).data[0];
  const name = requireName ? INVOICE_CUSTOMER_NAME : undefined;
  if (!found) return (await paddle.post<PaddleEntity<Customer>>("/customers", { email, name })).data.id;
  if (requireName && !found.name) await paddle.patch(`/customers/${found.id}`, { name });
  return found.id;
}

async function findOrCreateAddress(
  customerId: string,
  countryCode: string,
  postalCode: string,
  requireFull: boolean,
): Promise<string> {
  const found = await paddle.get<PaddleList<Address>>(`/customers/${customerId}/addresses?status=active`);
  const match = found.data.find(
    (a) => a.country_code === countryCode && (!requireFull || (a.first_line && a.city && a.region)),
  );
  if (match) return match.id;
  const created = await paddle.post<PaddleEntity<Address>>(`/customers/${customerId}/addresses`, {
    country_code: countryCode,
    postal_code: postalCode,
    ...(requireFull ? INVOICE_ADDRESS : {}),
  });
  return created.data.id;
}

// ---------- transactions ----------

export interface CreateTransactionInput {
  email: string;
  items: ItemInput[];
  /** checkout: automatic collection, paid via Paddle.js. invoice: manual collection, marked billed. */
  mode: "checkout" | "invoice";
  countryCode: string;
  postalCode: string;
  discountId?: string;
}

export async function createTransaction(input: CreateTransactionInput) {
  const isInvoice = input.mode === "invoice";
  const customerId = await findOrCreateCustomer(input.email, isInvoice);
  const addressId = await findOrCreateAddress(customerId, input.countryCode, input.postalCode, isInvoice);
  const invoice = isInvoice
      ? {
          collection_mode: "manual",
          status: "billed",
          billing_details: { enable_checkout: true, payment_terms: { interval: "day", frequency: 7 } },
        }
      : {};
  return paddle.post<PaddleEntity<Transaction>>("/transactions", {
    items: input.items,
    customer_id: customerId,
    address_id: addressId,
    ...(input.discountId ? { discount_id: input.discountId } : {}),
    ...invoice,
  });
}

export function listTransactions(filter: { subscription_id?: string | null; status?: string | null }) {
  return paddle.get<PaddleList<Transaction>>(
    `/transactions?${query({ ...filter, per_page: 30, order_by: "created_at[DESC]" })}`,
  );
}

export function cancelTransaction(id: string) {
  return paddle.patch<PaddleEntity<Transaction>>(`/transactions/${id}`, { status: "canceled" });
}

/** A transaction can only be revised once, and not after it has an adjustment. */
export function reviseTransaction(id: string, customerName: string) {
  return paddle.post<PaddleEntity<Transaction>>(`/transactions/${id}/revise`, { customer: { name: customerName } });
}

// ---------- adjustments ----------

export interface CreateAdjustmentInput {
  transactionId: string;
  action: "refund" | "credit";
  type: "full" | "partial";
  reason: string;
  /** Partial only: amount in minor units (tax inclusive) taken from the first line item. */
  amount?: string;
}

export async function createAdjustment(input: CreateAdjustmentInput) {
  let items: { item_id: string; type: "partial"; amount: string }[] | undefined;
  if (input.type === "partial") {
    if (!input.amount) throw new HttpError(400, "amount is required for partial adjustments");
    const txn = await paddle.get<PaddleEntity<Transaction>>(`/transactions/${input.transactionId}`);
    const lineItem = txn.data.details?.line_items[0];
    if (!lineItem) throw new HttpError(400, "Transaction has no line items to adjust");
    items = [{ item_id: lineItem.id, type: "partial", amount: input.amount }];
  }
  return paddle.post<PaddleEntity<Adjustment>>("/adjustments", {
    action: input.action,
    type: input.type,
    transaction_id: input.transactionId,
    reason: input.reason,
    items,
  });
}

export function listAdjustments(filter: { transaction_id?: string | null; subscription_id?: string | null }) {
  return paddle.get<PaddleList<Adjustment>>(`/adjustments?${query({ ...filter, per_page: 30, order_by: "id[DESC]" })}`);
}
