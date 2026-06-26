const API_VERSION = 'v59.0';

function headers(accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };
}

async function sfFetch(instanceUrl, accessToken, path) {
  const res = await fetch(`${instanceUrl}/services/data/${API_VERSION}${path}`, {
    headers: headers(accessToken),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`SF ${res.status}: ${err}`);
  }
  return res.json();
}

export async function runSoql(instanceUrl, accessToken, query) {
  return sfFetch(instanceUrl, accessToken, `/query/?q=${encodeURIComponent(query)}`);
}

export async function searchCases(instanceUrl, accessToken, { case_number, subject_keyword, status, priority, account_name, limit = 10 }) {
  const conditions = [];
  if (case_number)     conditions.push(`CaseNumber = '${case_number}'`);
  if (subject_keyword) conditions.push(`(Subject LIKE '%${subject_keyword}%' OR Description LIKE '%${subject_keyword}%')`);
  if (status)          conditions.push(`Status = '${status}'`);
  if (priority)        conditions.push(`Priority = '${priority}'`);
  if (account_name)    conditions.push(`Account.Name LIKE '%${account_name}%'`);

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const soql  = `SELECT Id, CaseNumber, Subject, Status, Priority, Account.Name, CreatedDate, LastModifiedDate FROM Case ${where} ORDER BY LastModifiedDate DESC LIMIT ${Math.min(limit, 50)}`;
  return runSoql(instanceUrl, accessToken, soql);
}

export async function getCaseDetails(instanceUrl, accessToken, { case_number, case_id }) {
  let soql;
  if (case_id) {
    soql = `SELECT Id, CaseNumber, Subject, Description, Status, Priority, Origin, Account.Name, Contact.Name, Owner.Name, CreatedDate, LastModifiedDate FROM Case WHERE Id = '${case_id}' LIMIT 1`;
  } else if (case_number) {
    soql = `SELECT Id, CaseNumber, Subject, Description, Status, Priority, Origin, Account.Name, Contact.Name, Owner.Name, CreatedDate, LastModifiedDate FROM Case WHERE CaseNumber = '${case_number}' LIMIT 1`;
  } else {
    return { error: 'Provide case_number or case_id' };
  }
  return runSoql(instanceUrl, accessToken, soql);
}

export async function getAccountCases(instanceUrl, accessToken, { account_name, status, limit = 10 }) {
  const conditions = [`Account.Name LIKE '%${account_name}%'`];
  if (status) conditions.push(`Status = '${status}'`);
  const soql = `SELECT Id, CaseNumber, Subject, Status, Priority, CreatedDate FROM Case WHERE ${conditions.join(' AND ')} ORDER BY LastModifiedDate DESC LIMIT ${Math.min(limit, 50)}`;
  return runSoql(instanceUrl, accessToken, soql);
}
