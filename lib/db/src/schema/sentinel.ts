import { jsonb, pgTable, text, timestamp, index } from "drizzle-orm/pg-core";

export const sentinelRecordsTable = pgTable(
  "sentinel_records",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    tenantId: text("tenant_id"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sentinel_records_kind_tenant_idx").on(table.kind, table.tenantId),
  ],
);

export type SentinelRecord = typeof sentinelRecordsTable.$inferSelect;
