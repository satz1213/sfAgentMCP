import Anthropic from '@anthropic-ai/sdk';
import { searchCases, getCaseDetails, getAccountCases, runSoql } from './salesforce.js';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-4-6';

const TOOLS = [
  {
    name: 'search_cases',
    description:
      'Search Salesforce cases by case number, subject keyword, status, priority, or account name. ' +
      'Use this when the user asks to find or list cases.',
    input_schema: {
      type: 'object',
      properties: {
        case_number:     { type: 'string', description: 'Exact case number, e.g. "00001234"' },
        subject_keyword: { type: 'string', description: 'Keyword to search in case subject or description' },
        status:          { type: 'string', description: 'Case status: New, Working, Escalated, Closed, etc.' },
        priority:        { type: 'string', description: 'Case priority: High, Medium, Low' },
        account_name:    { type: 'string', description: 'Filter by account / company name' },
        limit:           { type: 'number', description: 'Max results (default 10, max 50)' },
      },
      required: [],
    },
  },
  {
    name: 'get_case_details',
    description: 'Get full details of a single case including description, comments, owner, account, and contact.',
    input_schema: {
      type: 'object',
      properties: {
        case_number: { type: 'string', description: 'Case number like "00001234"' },
        case_id:     { type: 'string', description: 'Salesforce 18-character Case ID' },
      },
      required: [],
    },
  },
  {
    name: 'get_account_cases',
    description: 'List all cases for a given account / company, optionally filtered by status.',
    input_schema: {
      type: 'object',
      properties: {
        account_name: { type: 'string', description: 'Account or company name' },
        status:       { type: 'string', description: 'Optional status filter' },
        limit:        { type: 'number', description: 'Max results (default 10)' },
      },
      required: ['account_name'],
    },
  },
  {
    name: 'run_soql',
    description: 'Run a custom SOQL SELECT query when other tools are not specific enough.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Valid SOQL SELECT query' },
      },
      required: ['query'],
    },
  },
];

const SYSTEM_PROMPT = `You are a helpful Salesforce support assistant. You have read access to the \
organisation's Salesforce data and can look up cases, accounts, contacts, and other records in \
real time using the tools provided.

Guidelines:
- Always use a tool to fetch real data — never invent case numbers, statuses, or details.
- Format case details clearly using markdown: bold labels, bullet points, tables where appropriate.
- When listing multiple cases, use a concise numbered list or table.
- If a record is not found, say so clearly and offer an alternative way to search.
- Ask a clarifying question if the user's intent is ambiguous.
- Keep responses conversational but well-structured.`;

// In-memory conversation store: sessionId → { messages: [] }
const sessions = new Map();

async function executeTool(name, input, sfAuth) {
  try {
    switch (name) {
      case 'search_cases':     return await searchCases(sfAuth, input);
      case 'get_case_details': return await getCaseDetails(sfAuth, input);
      case 'get_account_cases': return await getAccountCases(sfAuth, input);
      case 'run_soql':         return await runSoql(sfAuth, input);
      default: return { error: `Unknown tool: ${name}` };
    }
  } catch (err) {
    return { error: err.message };
  }
}

export async function chat(sessionId, userMessage, sfAuth) {
  if (!sessions.has(sessionId)) sessions.set(sessionId, { messages: [] });
  const session = sessions.get(sessionId);

  session.messages.push({ role: 'user', content: userMessage });

  let response;
  for (let i = 0; i < 10; i++) {
    response = await client.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      messages: session.messages,
      tools: TOOLS,
    });

    if (response.stop_reason !== 'tool_use') break;

    const toolUseBlocks = response.content.filter((b) => b.type === 'tool_use');
    session.messages.push({ role: 'assistant', content: response.content });

    const toolResults = await Promise.all(
      toolUseBlocks.map(async (block) => ({
        type: 'tool_result',
        tool_use_id: block.id,
        content: JSON.stringify(await executeTool(block.name, block.input, sfAuth)),
      }))
    );

    session.messages.push({ role: 'user', content: toolResults });
  }

  session.messages.push({ role: 'assistant', content: response.content });

  return response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

export function clearSession(sessionId) {
  sessions.delete(sessionId);
}
