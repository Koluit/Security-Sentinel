import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListSentinelReportsQueryKey,
  useCreateSentinelReport,
} from "@workspace/api-client-react";
import { ArrowLeft, Cable, FileText, Plus, X } from "lucide-react";

type TenantLike = {
  id: string;
  name: string;
  tenantId: string;
  host?: string | null;
  restBaseUrl?: string | null;
  demo: boolean;
};

type PrebuiltKey =
  | "privacy_activity_logging"
  | "workday_account_signons"
  | "unidentified_signons"
  | "security_group_members_by_group"
  | "security_group_assignments_by_user"
  | "integration_events";

type PrebuiltOption = {
  key: PrebuiltKey;
  name: string;
  shortTitle: string;
  protocol: "REST" | "SOAP";
  service: string;
  operation: string;
  category: string;
  summary: string;
};

const PREBUILT_OPTIONS: PrebuiltOption[] = [
  {
    key: "privacy_activity_logging",
    name: "Privacy v1 — User Activity Logging",
    shortTitle: "Privacy v1 Activity Logging",
    protocol: "REST",
    service: "privacy/v1",
    operation: "GET /activityLogging",
    category: "Activity Logging",
    summary: "User, task, session, IP address, user agent, and timestamp.",
  },
  {
    key: "workday_account_signons",
    name: "Identity Management — Workday Account Signons",
    shortTitle: "Workday Account Signons",
    protocol: "SOAP",
    service: "Identity_Management",
    operation: "Get_Workday_Account_Signons",
    category: "Sign-ons",
    summary: "Successful and failed sign-ons for valid accounts, including IP, location, and MFA fields.",
  },
  {
    key: "unidentified_signons",
    name: "Identity Management — Unidentified Signons",
    shortTitle: "Unidentified Signons",
    protocol: "SOAP",
    service: "Identity_Management",
    operation: "Get_Unidentified_Signons",
    category: "Failed Sign-ons",
    summary: "Failed sign-on attempts with invalid usernames, proxy attempts, and failure reasons.",
  },
  {
    key: "security_group_members_by_group",
    name: "Human Resources — Security Group Members by Group",
    shortTitle: "Security Group Members by Group",
    protocol: "SOAP",
    service: "Human_Resources",
    operation: "Get_Assign_User-Based_Security_Group",
    category: "Security Group Membership",
    summary: "Retrieves a User-Based Security Group and all Workday accounts assigned to it.",
  },
  {
    key: "security_group_assignments_by_user",
    name: "Human Resources — Security Group Assignments by User",
    shortTitle: "Security Group Assignments by User",
    protocol: "SOAP",
    service: "Human_Resources",
    operation: "Get_User-Based_Security_Group_Assignments",
    category: "Security Group Membership",
    summary: "Retrieves Workday accounts and all user-based security groups assigned to each account.",
  },
  {
    key: "integration_events",
    name: "Integrations — Integration Events",
    shortTitle: "Integration Events",
    protocol: "SOAP",
    service: "Integrations",
    operation: "Get_Integration_Events",
    category: "Integration System Users",
    summary: "Integration runs including system, launch time, triggering user, status, and parameters.",
  },
];

const REPORT_CATEGORIES = [
  "Sign-ons",
  "Failed Sign-ons",
  "Security Group Membership",
  "Security Policy Changes",
  "Proxy/Impersonation",
  "Integration System Users",
  "Password/MFA",
  "Role Assignments",
  "Segregation of Duties",
  "Other",
];

function derivePreviewUrl(option: PrebuiltOption, tenant: TenantLike | undefined, soapVersion: string): string {
  if (!tenant) return "";
  let origin = "";
  if (tenant.restBaseUrl) {
    try {
      origin = new URL(tenant.restBaseUrl).origin;
    } catch {
      origin = "";
    }
  }
  if (!origin && tenant.host) {
    origin = tenant.host.startsWith("https://") ? tenant.host : `https://${tenant.host}`;
  }
  if (!origin) return "Configure a Workday host or REST base URL on this tenant first";
  const tid = encodeURIComponent(tenant.tenantId);
  if (option.protocol === "REST") {
    return `${origin}/ccx/api/privacy/v1/${tid}/activityLogging`;
  }
  const ver = /^v\d+\.\d+$/.test(soapVersion.trim()) ? soapVersion.trim() : "v47.1";
  return `${origin}/ccx/service/${tid}/${option.service}/${ver}`;
}

export default function AddDataSourceDialog({
  tenantId,
  tenant,
  disabled = false,
}: {
  tenantId: string;
  tenant?: TenantLike;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"choose" | "prebuilt" | "report">("choose");
  const [selectedKey, setSelectedKey] = useState<PrebuiltKey | null>(null);
  const [soapVersion, setSoapVersion] = useState("v47.1");
  const [error, setError] = useState("");
  const qc = useQueryClient();
  const create = useCreateSentinelReport();

  const selectedOption = useMemo(
    () => PREBUILT_OPTIONS.find((item) => item.key === selectedKey) ?? null,
    [selectedKey],
  );

  function resetAndClose() {
    setOpen(false);
    setMode("choose");
    setSelectedKey(null);
    setSoapVersion("v47.1");
    setError("");
  }

  function submitPrebuilt(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedOption) return;
    setError("");
    const data = new FormData(e.currentTarget);
    const parameters: Record<string, unknown> = {};

    if (selectedOption.protocol === "SOAP") {
      parameters.soapVersion = String(data.get("soapVersion") || "v47.1").trim();
    }
    if (selectedOption.key === "privacy_activity_logging") {
      parameters.windowHours = Number(data.get("windowHours") || 24);
      parameters.pageLimit = Number(data.get("pageLimit") || 100);
    } else if (
      selectedOption.key === "workday_account_signons" ||
      selectedOption.key === "unidentified_signons"
    ) {
      parameters.windowHours = Number(data.get("windowHours") || 12);
      const userFilter = String(data.get("usernameFilter") || "").trim();
      if (userFilter) parameters.usernameFilter = userFilter;
    } else if (selectedOption.key === "security_group_members_by_group") {
      const groupName = String(data.get("securityGroupName") || "").trim();
      if (groupName) parameters.securityGroupName = groupName;
    } else if (selectedOption.key === "security_group_assignments_by_user") {
      const userFilter = String(data.get("usernameFilter") || "").trim();
      if (userFilter) parameters.usernameFilter = userFilter;
    } else if (selectedOption.key === "integration_events") {
      parameters.windowHours = Number(data.get("windowHours") || 24);
      const sysId = String(data.get("integrationSystemId") || "").trim();
      if (sysId) parameters.integrationSystemId = sysId;
      const status = String(data.get("eventStatus") || "").trim();
      if (status) parameters.eventStatus = status;
    }

    create.mutate(
      {
        data: {
          tenantId,
          name: String(data.get("name") || selectedOption.name).trim(),
          sourceType: "prebuilt",
          endpointKey: selectedOption.key,
          format: selectedOption.protocol,
          category: selectedOption.category,
          schedule: String(data.get("schedule") || "Hourly"),
          parameters,
        },
      },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: getListSentinelReportsQueryKey({ tenantId }) });
          resetAndClose();
        },
        onError: (err: unknown) => {
          const message =
            err instanceof Error && err.message
              ? err.message
              : "Could not add this prebuilt endpoint. Verify the tenant host and try again.";
          setError(message);
        },
      },
    );
  }

  function submitReport(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const data = new FormData(e.currentTarget);
    let parameters: Record<string, unknown>;
    let fieldMapping: Record<string, unknown>;
    try {
      parameters = JSON.parse(String(data.get("parameters") || "{}")) as Record<string, unknown>;
      fieldMapping = JSON.parse(String(data.get("fieldMapping") || "{}")) as Record<string, unknown>;
      if (!parameters || Array.isArray(parameters) || !fieldMapping || Array.isArray(fieldMapping)) {
        throw new Error("Expected JSON objects");
      }
    } catch {
      setError("Prompts and field mapping must be valid JSON objects.");
      return;
    }
    create.mutate(
      {
        data: {
          tenantId,
          name: String(data.get("name") ?? ""),
          sourceType: "report",
          endpointUrl: String(data.get("endpointUrl") ?? ""),
          wsdlUrl: String(data.get("wsdlUrl") ?? ""),
          format: String(data.get("format") ?? "JSON") as "JSON" | "XML" | "SOAP",
          category: String(data.get("category") ?? "Other"),
          schedule: String(data.get("schedule") ?? "Daily"),
          parameters,
          fieldMapping,
        },
      },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: getListSentinelReportsQueryKey({ tenantId }) });
          resetAndClose();
        },
        onError: () => setError("Could not create this report source. Check the HTTPS URLs and try again."),
      },
    );
  }

  const modalEyebrow =
    mode === "choose"
      ? "NEW DATA SOURCE"
      : mode === "prebuilt"
        ? selectedOption
          ? `PREBUILT ${selectedOption.protocol} CONNECTOR`
          : "PREBUILT ENDPOINTS"
        : "CUSTOM RAAS REPORT";

  const modalTitle =
    mode === "choose"
      ? "Add Data Source"
      : mode === "prebuilt"
        ? selectedOption
          ? selectedOption.shortTitle
          : "Choose a prebuilt endpoint"
        : "Connect a custom report";

  return (
    <>
      <button
        className="button button-primary"
        onClick={() => {
          setError("");
          setMode("choose");
          setSelectedKey(null);
          setOpen(true);
        }}
        disabled={disabled}
        data-testid="button-add-data-source"
      >
        <Plus size={16} /> Add Data Source
      </button>

      {open && (
        <div
          className="drawer-scrim modal-scrim"
          onClick={(e) => {
            if (e.target === e.currentTarget) resetAndClose();
          }}
        >
          <div className="modal-card modal-card-wide" role="dialog" aria-modal="true" aria-label={modalTitle}>
            <div className="modal-header">
              <div>
                <div className="eyebrow">{modalEyebrow}</div>
                <h2 className="display">{modalTitle}</h2>
              </div>
              <button className="icon-button" onClick={resetAndClose} aria-label="Close">
                <X size={18} />
              </button>
            </div>

            {mode === "choose" && (
              <div className="source-type-chooser">
                <p className="modal-intro">
                  Choose whether to connect a prebuilt Workday security API or configure a custom RaaS report.
                </p>
                <div className="source-type-grid">
                  <button
                    type="button"
                    className="source-type-option"
                    onClick={() => {
                      setError("");
                      setSelectedKey(null);
                      setMode("prebuilt");
                    }}
                    data-testid="option-prebuilt-endpoint"
                  >
                    <div className="source-type-icon">
                      <Cable size={20} />
                    </div>
                    <strong>Prebuilt Endpoint</strong>
                    <span>
                      Connect directly to curated Workday REST and SOAP security APIs (Privacy v1, Sign-ons, Security Groups, Integration Events).
                    </span>
                  </button>
                  <button
                    type="button"
                    className="source-type-option"
                    onClick={() => {
                      setError("");
                      setMode("report");
                    }}
                    data-testid="option-custom-report"
                  >
                    <div className="source-type-icon">
                      <FileText size={20} />
                    </div>
                    <strong>Report</strong>
                    <span>
                      Connect a custom Workday RaaS report by supplying its endpoint URL, WSDL URL, prompts, and field mapping.
                    </span>
                  </button>
                </div>
                <div className="modal-actions">
                  <button type="button" className="button button-quiet" onClick={resetAndClose}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {mode === "prebuilt" && !selectedOption && (
              <div className="prebuilt-picker">
                <p className="modal-intro">
                  Select a Workday security or integration endpoint. Its URL and WSDL are derived automatically from the active tenant.
                </p>
                <div className="prebuilt-grid">
                  {PREBUILT_OPTIONS.map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      className="prebuilt-option-card"
                      onClick={() => {
                        setError("");
                        setSoapVersion("v47.1");
                        setSelectedKey(option.key);
                      }}
                      data-testid={`prebuilt-${option.key}`}
                    >
                      <div className="prebuilt-option-top">
                        <span className="status-pill status-neutral mono">{option.protocol}</span>
                        <span className="prebuilt-service mono">{option.service}</span>
                      </div>
                      <strong>{option.shortTitle}</strong>
                      <span className="prebuilt-summary">{option.summary}</span>
                      <span className="prebuilt-op mono">{option.operation}</span>
                    </button>
                  ))}
                </div>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="button button-quiet"
                    onClick={() => {
                      setError("");
                      setMode("choose");
                    }}
                  >
                    <ArrowLeft size={14} /> Back
                  </button>
                  <button type="button" className="button button-quiet" onClick={resetAndClose}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {mode === "prebuilt" && selectedOption && (
              <form className="form-stack" onSubmit={submitPrebuilt}>
                <p className="modal-intro">{selectedOption.summary}</p>
                <label className="field-label">
                  Display name
                  <input
                    name="name"
                    className="form-input"
                    required
                    defaultValue={selectedOption.name}
                  />
                </label>

                <div className="derived-url-box">
                  <span>DERIVED ENDPOINT ({selectedOption.protocol})</span>
                  <code className="mono">{derivePreviewUrl(selectedOption, tenant, soapVersion)}</code>
                </div>

                {selectedOption.protocol === "SOAP" && (
                  <div className="form-row">
                    <label className="field-label">
                      SOAP API version
                      <input
                        name="soapVersion"
                        className="form-input mono"
                        value={soapVersion}
                        onChange={(e) => setSoapVersion(e.target.value)}
                        placeholder="v47.1"
                        required
                      />
                    </label>
                    <label className="field-label">
                      Schedule
                      <select name="schedule" className="form-input" defaultValue="Hourly">
                        <option>Manual</option>
                        <option>Hourly</option>
                        <option>Daily</option>
                        <option>Custom</option>
                      </select>
                    </label>
                  </div>
                )}

                {selectedOption.key === "privacy_activity_logging" && (
                  <>
                    <div className="form-row">
                      <label className="field-label">
                        Rolling window (hours)
                        <input
                          name="windowHours"
                          className="form-input mono"
                          type="number"
                          min={1}
                          max={168}
                          defaultValue={24}
                          required
                        />
                      </label>
                      <label className="field-label">
                        Page limit
                        <input
                          name="pageLimit"
                          className="form-input mono"
                          type="number"
                          min={1}
                          max={1000}
                          defaultValue={100}
                          required
                        />
                      </label>
                    </div>
                    <label className="field-label">
                      Schedule
                      <select name="schedule" className="form-input" defaultValue="Hourly">
                        <option>Manual</option>
                        <option>Hourly</option>
                        <option>Daily</option>
                        <option>Custom</option>
                      </select>
                    </label>
                  </>
                )}

                {(selectedOption.key === "workday_account_signons" ||
                  selectedOption.key === "unidentified_signons") && (
                  <>
                    <div className="form-row">
                      <label className="field-label">
                        Rolling window (hours, max 23)
                        <input
                          name="windowHours"
                          className="form-input mono"
                          type="number"
                          min={1}
                          max={23}
                          defaultValue={12}
                          required
                        />
                      </label>
                      <label className="field-label">
                        Username regex filter (optional)
                        <input
                          name="usernameFilter"
                          className="form-input mono"
                          placeholder="Leave blank for all accounts"
                        />
                      </label>
                    </div>
                    <p className="settings-help">
                      Workday limits sign-on query windows to under 24 hours per request.
                    </p>
                  </>
                )}

                {selectedOption.key === "security_group_members_by_group" && (
                  <label className="field-label">
                    Security group name filter (optional)
                    <input
                      name="securityGroupName"
                      className="form-input"
                      placeholder="e.g. Security Administrator (leave blank for all groups)"
                    />
                  </label>
                )}

                {selectedOption.key === "security_group_assignments_by_user" && (
                  <label className="field-label">
                    Workday account username filter (optional)
                    <input
                      name="usernameFilter"
                      className="form-input"
                      placeholder="Leave blank to retrieve all accounts"
                    />
                  </label>
                )}

                {selectedOption.key === "integration_events" && (
                  <>
                    <div className="form-row">
                      <label className="field-label">
                        Rolling window (hours)
                        <input
                          name="windowHours"
                          className="form-input mono"
                          type="number"
                          min={1}
                          max={168}
                          defaultValue={24}
                          required
                        />
                      </label>
                      <label className="field-label">
                        Event status filter (optional)
                        <select name="eventStatus" className="form-input" defaultValue="">
                          <option value="">All statuses</option>
                          <option value="Completed">Completed</option>
                          <option value="Failed">Failed</option>
                          <option value="CompletedWithErrors">Completed With Errors</option>
                          <option value="Processing">Processing</option>
                        </select>
                      </label>
                    </div>
                    <label className="field-label">
                      Integration System ID filter (optional)
                      <input
                        name="integrationSystemId"
                        className="form-input mono"
                        placeholder="Leave blank for all integrations"
                      />
                    </label>
                  </>
                )}

                {error && <div className="form-error">{error}</div>}
                <div className="modal-actions">
                  <button
                    type="button"
                    className="button button-quiet"
                    onClick={() => {
                      setError("");
                      setSelectedKey(null);
                    }}
                  >
                    <ArrowLeft size={14} /> Back
                  </button>
                  <button type="submit" className="button button-primary" disabled={create.isPending}>
                    {create.isPending ? "Adding…" : "Add Prebuilt Endpoint"}
                  </button>
                </div>
              </form>
            )}

            {mode === "report" && (
              <form className="form-stack" onSubmit={submitReport}>
                <p className="modal-intro">
                  Add a custom Workday RaaS report endpoint and WSDL so Sentinel can collect tenant signals.
                </p>
                <label className="field-label">
                  Report name
                  <input name="name" className="form-input" required placeholder="e.g. Sign-on activity" />
                </label>
                <label className="field-label">
                  Endpoint URL
                  <input
                    name="endpointUrl"
                    className="form-input mono"
                    required
                    type="url"
                    placeholder="https://wd2-impl-services1.workday.com/ccx/service/..."
                  />
                </label>
                <label className="field-label">
                  WSDL URL
                  <input
                    name="wsdlUrl"
                    className="form-input mono"
                    required
                    type="url"
                    placeholder="https://wd2-impl-services1.workday.com/ccx/service/.../Report?wsdl"
                  />
                </label>
                <div className="form-row">
                  <label className="field-label">
                    Format
                    <select className="form-input" name="format">
                      <option>JSON</option>
                      <option>XML</option>
                      <option>SOAP</option>
                    </select>
                  </label>
                  <label className="field-label">
                    Category
                    <select className="form-input" name="category">
                      {REPORT_CATEGORIES.map((category) => (
                        <option key={category}>{category}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="field-label">
                  Schedule
                  <select name="schedule" className="form-input" defaultValue="Daily">
                    <option>Manual</option>
                    <option>Hourly</option>
                    <option>Daily</option>
                    <option>Custom</option>
                  </select>
                </label>
                <label className="field-label">
                  Prompts / parameters (JSON)
                  <textarea
                    name="parameters"
                    className="form-input"
                    rows={3}
                    defaultValue={'{"startDate":"last_24_hours"}'}
                  />
                </label>
                <p className="settings-help">Use last_24_hours for a rolling date window.</p>
                <label className="field-label">
                  Field mapping (JSON)
                  <textarea
                    name="fieldMapping"
                    className="form-input"
                    rows={3}
                    defaultValue={
                      '{"user":"User","timestamp":"Sign-on Moment","ip":"Source IP","securityGroup":"Security Group","domain":"Domain","action":"Action","oldValue":"Old Value","newValue":"New Value"}'
                    }
                  />
                </label>
                {error && <div className="form-error">{error}</div>}
                <div className="modal-actions">
                  <button
                    type="button"
                    className="button button-quiet"
                    onClick={() => {
                      setError("");
                      setMode("choose");
                    }}
                  >
                    <ArrowLeft size={14} /> Back
                  </button>
                  <button type="submit" className="button button-primary" disabled={create.isPending}>
                    {create.isPending ? "Adding…" : "Add Report"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
