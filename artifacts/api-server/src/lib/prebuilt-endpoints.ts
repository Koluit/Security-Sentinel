type Json = Record<string, unknown>;

export type PrebuiltEndpointKey =
  | "privacy_activity_logging"
  | "workday_account_signons"
  | "unidentified_signons"
  | "security_group_members_by_group"
  | "security_group_assignments_by_user"
  | "integration_events";

export interface PrebuiltEndpointSpec {
  key: PrebuiltEndpointKey;
  label: string;
  protocol: "REST" | "SOAP";
  format: "REST" | "SOAP";
  category: string;
  service: string;
  operation: string;
  responseItemTag: string;
}

export const PREBUILT_ENDPOINTS: Record<PrebuiltEndpointKey, PrebuiltEndpointSpec> = {
  privacy_activity_logging: {
    key: "privacy_activity_logging",
    label: "Privacy v1 — User Activity Logging",
    protocol: "REST",
    format: "REST",
    category: "Activity Logging",
    service: "privacy/v1",
    operation: "GET /activityLogging",
    responseItemTag: "",
  },
  workday_account_signons: {
    key: "workday_account_signons",
    label: "Identity Management — Workday Account Signons",
    protocol: "SOAP",
    format: "SOAP",
    category: "Sign-ons",
    service: "Identity_Management",
    operation: "Get_Workday_Account_Signons",
    responseItemTag: "Workday_Account_Signon",
  },
  unidentified_signons: {
    key: "unidentified_signons",
    label: "Identity Management — Unidentified Signons",
    protocol: "SOAP",
    format: "SOAP",
    category: "Failed Sign-ons",
    service: "Identity_Management",
    operation: "Get_Unidentified_Signons",
    responseItemTag: "Unidentified_Signon",
  },
  security_group_members_by_group: {
    key: "security_group_members_by_group",
    label: "Human Resources — Security Group Members by Group",
    protocol: "SOAP",
    format: "SOAP",
    category: "Security Group Membership",
    service: "Human_Resources",
    operation: "Get_Assign_User-Based_Security_Group",
    responseItemTag: "Assign_User-Based_Security_Group",
  },
  security_group_assignments_by_user: {
    key: "security_group_assignments_by_user",
    label: "Human Resources — Security Group Assignments by User",
    protocol: "SOAP",
    format: "SOAP",
    category: "Security Group Membership",
    service: "Human_Resources",
    operation: "Get_User-Based_Security_Group_Assignments",
    responseItemTag: "Assign_User-Based_Security_Groups",
  },
  integration_events: {
    key: "integration_events",
    label: "Integrations — Integration Events",
    protocol: "SOAP",
    format: "SOAP",
    category: "Integration System Users",
    service: "Integrations",
    operation: "Get_Integration_Events",
    responseItemTag: "Integration_Event",
  },
};

export function isPrebuiltEndpointKey(value: unknown): value is PrebuiltEndpointKey {
  return typeof value === "string" && value in PREBUILT_ENDPOINTS;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function resolveTenantOrigin(tenantData: Json): string {
  const restBase = typeof tenantData.restBaseUrl === "string" ? tenantData.restBaseUrl.trim() : "";
  if (restBase) {
    try {
      return new URL(restBase).origin;
    } catch {
      // Fall through to host
    }
  }
  const host = typeof tenantData.host === "string" ? tenantData.host.trim() : "";
  if (host) {
    const normalized = host.startsWith("https://") ? host : `https://${host.replace(/^http:\/\//, "")}`;
    return new URL(normalized).origin;
  }
  throw new Error("Tenant must have a Workday host or REST base URL configured before adding a prebuilt endpoint.");
}

export function sanitizeSoapVersion(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (/^v\d+\.\d+$/.test(text)) return text;
  return "v47.1";
}

export function resolvePrebuiltUrls(
  endpointKey: PrebuiltEndpointKey,
  tenantData: Json,
  parameters: Json,
): { endpointUrl: string; wsdlUrl: string; spec: PrebuiltEndpointSpec } {
  const spec = PREBUILT_ENDPOINTS[endpointKey];
  const origin = resolveTenantOrigin(tenantData);
  const workdayTenantId = encodeURIComponent(typeof tenantData.tenantId === "string" ? tenantData.tenantId.trim() : "");
  if (!workdayTenantId) {
    throw new Error("Tenant ID is required to derive prebuilt endpoint URLs.");
  }
  if (spec.protocol === "REST") {
    return {
      spec,
      endpointUrl: `${origin}/ccx/api/privacy/v1/${workdayTenantId}/activityLogging`,
      wsdlUrl: "",
    };
  }
  const version = sanitizeSoapVersion(parameters.soapVersion);
  const endpointUrl = `${origin}/ccx/service/${workdayTenantId}/${spec.service}/${version}`;
  return {
    spec,
    endpointUrl,
    wsdlUrl: `${endpointUrl}?wsdl`,
  };
}

function clampedHours(value: unknown, fallback: number, maxHours: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.max(parsed, 0.25), maxHours);
}

export function buildPrivacyQueryUrl(endpointUrl: string, parameters: Json, previewLimit = 25): string {
  const hours = clampedHours(parameters.windowHours, 24, 168);
  const rawLimit = Number(parameters.pageLimit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), previewLimit) : previewLimit;
  const to = new Date().toISOString();
  const from = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const url = new URL(endpointUrl);
  url.searchParams.set("from", from);
  url.searchParams.set("to", to);
  url.searchParams.set("limit", String(limit));
  return url.toString();
}

export function buildPrebuiltSoapEnvelope(
  endpointKey: PrebuiltEndpointKey,
  parameters: Json,
  wsse?: { username: string; password: string; tenantId: string },
): string {
  const version = sanitizeSoapVersion(parameters.soapVersion);
  const headerXml = wsse
    ? `<soapenv:Header><wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd" soapenv:mustUnderstand="1"><wsse:UsernameToken><wsse:Username>${escapeXml(wsse.username.includes("@") ? wsse.username : `${wsse.username}@${wsse.tenantId}`)}</wsse:Username><wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">${escapeXml(wsse.password)}</wsse:Password></wsse:UsernameToken></wsse:Security></soapenv:Header>`
    : "<soapenv:Header/>";

  let bodyXml = "";
  const responseFilter = "<wd:Response_Filter><wd:Page>1</wd:Page><wd:Count>10</wd:Count></wd:Response_Filter>";

  if (endpointKey === "workday_account_signons") {
    const hours = clampedHours(parameters.windowHours, 12, 23);
    const to = new Date().toISOString();
    const from = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const userFilter = typeof parameters.usernameFilter === "string" && parameters.usernameFilter.trim()
      ? `<wd:User_Name>${escapeXml(parameters.usernameFilter.trim())}</wd:User_Name>`
      : "";
    bodyXml = `<wd:Get_Workday_Account_Signons_Request wd:version="${version}"><wd:Request_Criteria><wd:From_DateTime>${from}</wd:From_DateTime><wd:To_DateTime>${to}</wd:To_DateTime>${userFilter}</wd:Request_Criteria>${responseFilter}</wd:Get_Workday_Account_Signons_Request>`;
  } else if (endpointKey === "unidentified_signons") {
    const hours = clampedHours(parameters.windowHours, 12, 23);
    const to = new Date().toISOString();
    const from = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const userFilter = typeof parameters.usernameFilter === "string" && parameters.usernameFilter.trim()
      ? `<wd:User_Name>${escapeXml(parameters.usernameFilter.trim())}</wd:User_Name>`
      : "";
    bodyXml = `<wd:Get_Unidentified_Signons_Request wd:version="${version}"><wd:Request_Criteria><wd:From_DateTime>${from}</wd:From_DateTime><wd:To_DateTime>${to}</wd:To_DateTime>${userFilter}</wd:Request_Criteria>${responseFilter}</wd:Get_Unidentified_Signons_Request>`;
  } else if (endpointKey === "security_group_members_by_group") {
    const groupName = typeof parameters.securityGroupName === "string" ? parameters.securityGroupName.trim() : "";
    const criteria = groupName
      ? `<wd:Request_Criteria><wd:User-Based_Security_Group_Name>${escapeXml(groupName)}</wd:User-Based_Security_Group_Name></wd:Request_Criteria>`
      : "";
    bodyXml = `<wd:Get_Assign_User-Based_Security_Group_Request wd:version="${version}">${criteria}${responseFilter}</wd:Get_Assign_User-Based_Security_Group_Request>`;
  } else if (endpointKey === "security_group_assignments_by_user") {
    const username = typeof parameters.usernameFilter === "string" ? parameters.usernameFilter.trim() : "";
    const criteria = username
      ? `<wd:Request_References><wd:Workday_Account_Reference><wd:ID wd:type="WorkdayUserName">${escapeXml(username)}</wd:ID></wd:Workday_Account_Reference></wd:Request_References>`
      : "";
    bodyXml = `<wd:Get_Assign_User-Based_Security_Groups_Request wd:version="${version}">${criteria}${responseFilter}</wd:Get_Assign_User-Based_Security_Groups_Request>`;
  } else if (endpointKey === "integration_events") {
    const hours = clampedHours(parameters.windowHours, 24, 168);
    const to = new Date().toISOString();
    const from = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const systemId = typeof parameters.integrationSystemId === "string" && parameters.integrationSystemId.trim()
      ? `<wd:Integration_System_Reference><wd:ID wd:type="Integration_System_ID">${escapeXml(parameters.integrationSystemId.trim())}</wd:ID></wd:Integration_System_Reference>`
      : "";
    const status = typeof parameters.eventStatus === "string" && parameters.eventStatus.trim()
      ? `<wd:Integration_Event_Status_Reference><wd:ID wd:type="Background_Process_Runtime_Status_ID">${escapeXml(parameters.eventStatus.trim())}</wd:ID></wd:Integration_Event_Status_Reference>`
      : "";
    bodyXml = `<wd:Get_Integration_Events_Request wd:version="${version}"><wd:Request_Criteria>${systemId}${status}<wd:Sent_After>${from}</wd:Sent_After><wd:Sent_Before>${to}</wd:Sent_Before></wd:Request_Criteria>${responseFilter}</wd:Get_Integration_Events_Request>`;
  }

  return `<?xml version="1.0" encoding="utf-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wd="urn:com.workday/bsvc">${headerXml}<soapenv:Body>${bodyXml}</soapenv:Body></soapenv:Envelope>`;
}

export function parseSoapResponseRows(xml: string, itemTag: string): Json[] {
  const escapedTag = itemTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const itemRegex = new RegExp(`<(?:[\\w.-]+:)?${escapedTag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escapedTag}>`, "gi");
  const matches = [...xml.matchAll(itemRegex)].slice(0, 25);
  return matches.map((match) => {
    const row: Json = {};
    const leafRegex = /<(?:[\w.-]+:)?([\w.-]+)\b[^>]*>([^<]+)<\/(?:[\w.-]+:)?\1>/g;
    for (const leaf of match[1].matchAll(leafRegex)) {
      const key = leaf[1];
      const val = leaf[2].trim();
      if (!val) continue;
      if (row[key] === undefined) row[key] = val;
      else if (Array.isArray(row[key])) (row[key] as string[]).push(val);
      else row[key] = [row[key], val];
    }
    return row;
  });
}
