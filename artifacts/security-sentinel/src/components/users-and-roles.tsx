import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetSentinelSessionQueryKey,
  getListSentinelUsersQueryKey,
  useGetSentinelSession,
  useListSentinelTenants,
  useListSentinelUsers,
  useUpdateSentinelUser,
  type SentinelAppUser,
} from "@workspace/api-client-react";
import { LockKeyhole, Shield, Users } from "lucide-react";

type Role = "Admin" | "Analyst" | "Viewer";
type Tenant = { id: string; name: string; demo: boolean };

function formatMemberIdentity(member: SentinelAppUser): { primary: string; secondary: string; secondaryMono: boolean } {
  const displayName = member.displayName?.trim() || "";
  const email = member.email?.trim() || "";
  if (displayName && email && displayName.toLowerCase() !== email.toLowerCase()) {
    return { primary: displayName, secondary: email, secondaryMono: false };
  }
  if (displayName) {
    return { primary: displayName, secondary: member.userId, secondaryMono: true };
  }
  if (email) {
    return { primary: email, secondary: member.userId, secondaryMono: true };
  }
  return { primary: "App member", secondary: member.userId, secondaryMono: true };
}

export default function UsersAndRoles() {
  const session = useGetSentinelSession({ query: { queryKey: getGetSentinelSessionQueryKey() } });
  const membersQuery = useListSentinelUsers({
    query: { enabled: session.data?.role === "Admin", queryKey: getListSentinelUsersQueryKey() },
  });
  const tenantsQuery = useListSentinelTenants();
  const queryClient = useQueryClient();
  const members = membersQuery.data ?? [];
  const tenants = (tenantsQuery.data ?? []) as Tenant[];

  if (session.isLoading) return <section className="panel settings-panel">Loading access policy…</section>;
  if (session.data?.role !== "Admin") {
    return <section className="panel settings-panel access-denied">
      <LockKeyhole size={22} />
      <h2 className="display">Admin access required</h2>
      <p>Only an Admin can view or change app roles and tenant assignments.</p>
    </section>;
  }

  return <section className="panel users-panel">
    <div className="panel-heading">
      <div><div className="eyebrow">TEAM ACCESS</div><h2 className="display">App members</h2></div>
      <Users size={20} />
    </div>
    <p className="settings-help">Admin access is assigned explicitly. New members start as Viewers and can access the Demo Tenant until an Admin changes their access.</p>
    {membersQuery.isLoading && <div className="loading-note">Loading team members…</div>}
    {membersQuery.isError && <div className="form-error">Unable to load team members.</div>}
    {!membersQuery.isLoading && !membersQuery.isError && members.length === 0 && <div className="empty-state"><Shield size={20}/><strong>No members found</strong><span>Members appear after signing into the app.</span></div>}
    <div className="users-list">
      {members.map((member) => <MemberRow key={member.userId} member={member} tenants={tenants} onSaved={() => {
        void queryClient.invalidateQueries({ queryKey: getListSentinelUsersQueryKey() });
      }}/>)}
    </div>
  </section>;
}

function MemberRow({ member, tenants, onSaved }: { member: SentinelAppUser; tenants: Tenant[]; onSaved: () => void }) {
  const update = useUpdateSentinelUser();
  const [role, setRole] = useState<Role>(member.role);
  const [tenantIds, setTenantIds] = useState<string[]>(member.tenantIds);
  const [message, setMessage] = useState("");
  const identity = formatMemberIdentity(member);

  function save() {
    setMessage("");
    update.mutate(
      { params: { userId: member.userId }, data: { role, tenantIds } },
      {
        onSuccess: () => {
          setMessage("Saved");
          onSaved();
        },
        onError: () => setMessage("Could not save access changes."),
      },
    );
  }

  return <div className="user-role-row" data-testid={`member-row-${member.userId}`}>
    <div className="user-id-cell" title={member.userId}>
      <strong data-testid={`member-name-${member.userId}`}>{identity.primary}</strong>
      <span className={identity.secondaryMono ? "mono" : undefined} data-testid={`member-sub-${member.userId}`}>
        {identity.secondary}
      </span>
    </div>
    <label className="field-label">Role
      <select className="form-input" value={role} onChange={(event) => setRole(event.target.value as Role)}>
        <option>Admin</option><option>Analyst</option><option>Viewer</option>
      </select>
    </label>
    <label className="field-label">Tenant access
      <select className="form-input tenant-multi-select" multiple value={tenantIds} onChange={(event) => {
        setTenantIds(Array.from(event.target.selectedOptions, (option) => option.value));
      }}>
        {tenants.map((tenant) => <option key={tenant.id} value={tenant.id}>{tenant.name}{tenant.demo ? " (Demo)" : ""}</option>)}
      </select>
    </label>
    <button className="button button-primary" onClick={save} disabled={update.isPending}>
      {update.isPending ? "Saving…" : "Save access"}
    </button>
    {message && <span role="status" className={message === "Saved" ? "save-status" : "form-error"}>{message}</span>}
  </div>;
}
