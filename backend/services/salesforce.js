// All functions accept an `auth` object: { accessToken, instanceUrl }
// Tokens are obtained via the Authorization Code + PKCE flow in server.js.

const SF_API_VERSION = process.env.SF_API_VERSION || 'v59.0';

// ── Low-level REST helper ──────────────────────────────────────────────────
async function sfFetch({ accessToken, instanceUrl }, path) {
  const res = await fetch(`${instanceUrl}/services/data/${SF_API_VERSION}${path}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Salesforce API error (${res.status}): ${body}`);
  }

  return res.json();
}

function escapeSoql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function soqlQuery(auth, soql) {
  return sfFetch(auth, `/query?q=${encodeURIComponent(soql.trim())}`);
}

// ── Tool implementations ───────────────────────────────────────────────────

export async function searchCases(auth, { case_number, subject_keyword, status, priority, account_name, limit = 10 } = {}) {
  const conditions = [];
  if (case_number)      conditions.push(`CaseNumber = '${escapeSoql(case_number)}'`);
  if (subject_keyword) {
    const kw = escapeSoql(subject_keyword);
    conditions.push(`(Subject LIKE '%${kw}%' OR Description LIKE '%${kw}%')`);
  }
  if (status)        conditions.push(`Status = '${escapeSoql(status)}'`);
  if (priority)      conditions.push(`Priority = '${escapeSoql(priority)}'`);
  if (account_name)  conditions.push(`Account.Name LIKE '%${escapeSoql(account_name)}%'`);

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const soql = `
    SELECT Id, CaseNumber, Subject, Status, Priority, Type, Origin,
           CreatedDate, LastModifiedDate, IsEscalated,
           Account.Name, Contact.Name, Owner.Name
    FROM Case
    ${where}
    ORDER BY LastModifiedDate DESC
    LIMIT ${Math.min(Number(limit) || 10, 50)}
  `;
  return soqlQuery(auth, soql);
}

export async function getCaseDetails(auth, { case_number, case_id } = {}) {
  if (!case_number && !case_id) return { error: 'Provide case_number or case_id.' };

  const filter = case_id
    ? `Id = '${escapeSoql(case_id)}'`
    : `CaseNumber = '${escapeSoql(case_number)}'`;

  const soql = `
    SELECT Id, CaseNumber, Subject, Status, Priority, Type, Origin,
           Description, CreatedDate, LastModifiedDate, ClosedDate, IsEscalated,
           Account.Name, Account.Id, Contact.Name, Contact.Email, Owner.Name,
           (SELECT Id, TextBody, CreatedDate, CreatedBy.Name
              FROM CaseComments ORDER BY CreatedDate DESC LIMIT 10)
    FROM Case WHERE ${filter} LIMIT 1
  `;
  return soqlQuery(auth, soql);
}

export async function getAccountCases(auth, { account_name, status, limit = 10 } = {}) {
  if (!account_name) return { error: 'account_name is required.' };

  const conditions = [`Account.Name LIKE '%${escapeSoql(account_name)}%'`];
  if (status) conditions.push(`Status = '${escapeSoql(status)}'`);

  const soql = `
    SELECT Id, CaseNumber, Subject, Status, Priority, CreatedDate, LastModifiedDate
    FROM Case
    WHERE ${conditions.join(' AND ')}
    ORDER BY LastModifiedDate DESC
    LIMIT ${Math.min(Number(limit) || 10, 50)}
  `;
  return soqlQuery(auth, soql);
}

export async function runSoql(auth, { query } = {}) {
  if (!query) return { error: 'query is required.' };
  if (!/^\s*SELECT\s/i.test(query)) return { error: 'Only SELECT queries are permitted.' };
  return soqlQuery(auth, query);
}
