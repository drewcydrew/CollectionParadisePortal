const express = require('express');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const {
  ENDPOINTS,
  createGatewayClient,
  resolveGatewayConfig,
  isAuthorised
} = require('./agent-gateway');
const { version: packageVersion } = require('../package.json');
const SERVER_INSTRUCTIONS = require('./collection-data-instructions');

function jsonRpcError(res, httpStatus, code, message) {
  return res.status(httpStatus).json({
    jsonrpc: '2.0',
    error: { code, message },
    id: null
  });
}

// Builds a zod raw shape from a gateway endpoint's param specs.
function buildInputSchema(endpointConfig) {
  const shape = {};
  for (const [name, spec] of Object.entries(endpointConfig.params || {})) {
    let schema;
    if (spec.type === 'integer') {
      if (Array.isArray(spec.enum) && spec.enum.length > 0) {
        schema = z.union(spec.enum.map(value => z.literal(value)));
      } else {
        schema = z.number().int();
        if (spec.min !== undefined) schema = schema.min(spec.min);
        if (spec.max !== undefined) schema = schema.max(spec.max);
      }
    } else if (spec.type === 'boolean') {
      schema = z.boolean();
    } else {
      schema = spec.required ? z.string().min(1) : z.string();
    }

    let description = spec.description || '';
    if (spec.enumList) {
      description += ` Allowed values (comma-separated): ${spec.enumList.join(', ')}.`;
    }
    shape[name] = (spec.required ? schema : schema.optional()).describe(description.trim());
  }
  return shape;
}

function formatGatewayError(body) {
  const lines = [body.error || 'Request failed.'];
  if (Array.isArray(body.details) && body.details.length > 0) {
    lines.push(...body.details.map(detail => `- ${detail}`));
  }
  if (Array.isArray(body.validParams)) {
    lines.push(`Valid parameters: ${body.validParams.join(', ')}.`);
  }
  if (body.status) {
    lines.push(`Upstream status: ${body.status}.`);
  }
  return lines.join('\n');
}

function createMcpServer(client) {
  const server = new McpServer(
    { name: 'collection-paradise', version: packageVersion || '1.0.0' },
    { instructions: SERVER_INSTRUCTIONS }
  );

  for (const [endpoint, endpointConfig] of Object.entries(ENDPOINTS)) {
    if (!endpointConfig.mcp || !endpointConfig.mcp.toolName) continue;

    server.registerTool(
      endpointConfig.mcp.toolName,
      {
        title: endpointConfig.mcp.title || endpointConfig.mcp.toolName,
        description: endpointConfig.mcp.description || endpointConfig.description,
        inputSchema: buildInputSchema(endpointConfig),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      async (args) => {
        const { body } = await client.callEndpoint(endpoint, args || {});
        if (!body.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: formatGatewayError(body) }]
          };
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(body.data) }]
        };
      }
    );
  }

  return server;
}

module.exports = function(pool, TABLES, cache, options = {}) {
  const router = express.Router();
  const client = createGatewayClient(resolveGatewayConfig(options));

  router.use((req, res, next) => {
    if (req.method === 'OPTIONS' || isAuthorised(req)) {
      return next();
    }
    res.setHeader('WWW-Authenticate', 'Bearer');
    return jsonRpcError(res, 401, -32001, 'Unauthorized: provide Authorization: Bearer <AGENT_API_KEY> or x-agent-api-key.');
  });

  // Stateless Streamable HTTP: a fresh server + transport per request, so it survives
  // restarts and multiple instances without session affinity.
  router.post('/', async (req, res) => {
    const server = createMcpServer(client);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('[mcp-server] Error handling request:', err);
      if (!res.headersSent) {
        jsonRpcError(res, 500, -32603, 'Internal server error');
      }
    }
  });

  const methodNotAllowed = (req, res) => {
    res.setHeader('Allow', 'POST');
    return jsonRpcError(res, 405, -32000, 'Method not allowed. This stateless MCP server only accepts POST.');
  };
  router.get('/', methodNotAllowed);
  router.delete('/', methodNotAllowed);

  return router;
};

module.exports.createMcpServer = createMcpServer;
