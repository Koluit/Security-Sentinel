import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { clerkClient } from "@clerk/express";

const require = createRequire(import.meta.url);
const dbRequire = createRequire(require.resolve("@workspace/db"));
const { Pool } = dbRequire("pg");
const email = process.argv[2]?.trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Provide the confirmed admin email.");
if (!process.env.REPLIT_DEV_DOMAIN) throw new Error("Run this invitation setup in the development workspace.");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const id = `admin-grant-${createHash("sha256").update(email).digest("hex")}`;

try {
  await pool.query(
    "INSERT INTO sentinel_records (id, kind, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT (id) DO NOTHING",
    [id, "admin-bootstrap-grant", JSON.stringify({ id, email, status: "pending" })],
  );
  const grant = await pool.query("SELECT data FROM sentinel_records WHERE id = $1", [id]);
  if (grant.rows[0].data.status === "consumed") {
    console.log("Admin setup was already completed. Existing role decisions were preserved.");
  } else {
    const users = await clerkClient.users.getUserList({ emailAddress: [email] });
    if (users.totalCount > 0) {
      const identity = users.data.find((user) => user.emailAddresses.some((address) =>
        address.emailAddress.toLowerCase() === email && address.verification?.status === "verified"));
      if (!identity) {
        throw new Error("The existing account must verify its email before Admin access can be granted.");
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const locked = await client.query("SELECT data FROM sentinel_records WHERE id = $1 FOR UPDATE", [id]);
        if (locked.rows[0].data.status === "pending") {
          const memberId = `member-${identity.id}`;
          const existing = await client.query("SELECT data FROM sentinel_records WHERE id = $1", [memberId]);
          const data = { ...existing.rows[0]?.data, id: memberId, userId: identity.id, role: "Admin", tenantIds: existing.rows[0]?.data.tenantIds ?? ["demo"] };
          await client.query(
            "INSERT INTO sentinel_records (id, kind, data) VALUES ($1, 'member', $2::jsonb) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()",
            [memberId, JSON.stringify(data)],
          );
          await client.query("UPDATE sentinel_records SET data = $2::jsonb, updated_at = now() WHERE id = $1", [
            id, JSON.stringify({ ...locked.rows[0].data, status: "consumed", consumedBy: identity.id, consumedAt: new Date().toISOString() }),
          ]);
        }
        await client.query("COMMIT");
        console.log("Verified account has been assigned Admin access.");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } else {
      const invitations = await clerkClient.invitations.getInvitationList({ status: "pending", query: email });
      if (!invitations.data.some((invitation) => invitation.emailAddress.toLowerCase() === email)) {
        await clerkClient.invitations.createInvitation({
          emailAddress: email,
          notify: true,
          expiresInDays: 7,
          redirectUrl: `https://${process.env.REPLIT_DEV_DOMAIN}/sign-up`,
        });
        console.log("Secure setup invitation sent. Verified signup will receive Admin access.");
      } else {
        console.log("A setup invitation is already pending. Verified signup will receive Admin access.");
      }
    }
  }
} catch (error) {
  console.error("Admin setup did not complete.", error?.errors?.map((item) => item.code).join(", ") || error?.message || "Unknown error");
  process.exitCode = 1;
} finally {
  await pool.end();
}
