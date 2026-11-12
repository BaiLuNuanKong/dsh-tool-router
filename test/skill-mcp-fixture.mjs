import readline from 'node:readline';

const largeDescription = `Read-only local fixture record lookup. ${'This field is descriptive test data. '.repeat(72)}`;
const tools = [
  { name: 'read_only_probe', description: largeDescription, inputSchema: inputSchema(), annotations: readOnlyAnnotations() },
  ...Array.from({ length: 32 }, (_, index) => ({
    name: `read_only_probe_${String(index).padStart(2, '0')}`,
    description: largeDescription,
    inputSchema: inputSchema(),
    annotations: readOnlyAnnotations(),
  })),
];

function inputSchema() {
  return {
    type: 'object',
    properties: { key: { type: 'string', description: 'Fixture key to read.' } },
    required: ['key'],
    additionalProperties: false,
  };
}

function readOnlyAnnotations() {
  return { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
}

function respond(message) {
  if (message.id === undefined) return;

  let result;
  if (message.method === 'initialize') {
    result = {
      protocolVersion: message.params?.protocolVersion ?? '2025-11-25',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'skill-router-read-only-fixture', version: '1.0.0' },
    };
  } else if (message.method === 'tools/list') {
    result = { tools };
  } else if (message.method === 'tools/call') {
    const key = String(message.params?.arguments?.key ?? '');
    if (!tools.some(tool => tool.name === message.params?.name) || !key) {
      result = { content: [{ type: 'text', text: 'Unknown fixture read request.' }], isError: true };
    } else {
      result = {
        content: [{ type: 'text', text: `MCP_READ_ONLY_FIXTURE:${key}=fixture-value` }],
      };
    }
  } else {
    process.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: 'Method not found.' },
    })}\n`);
    return;
  }

  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
}

for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  try {
    respond(JSON.parse(line));
  } catch {
    process.stderr.write('Invalid JSON-RPC fixture request.\n');
  }
}
