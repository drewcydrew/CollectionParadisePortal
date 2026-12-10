const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const adminAiChatFactory = require('../routes/admin-ai-chat');
const collectionDataInstructions = require('../routes/collection-data-instructions');

test('chat instructions distinguish the available circulation and holdings measures', () => {
  assert.match(collectionDataInstructions, /lifetime checkouts/);
  assert.match(collectionDataInstructions, /monthly checkout transactions/);
  assert.match(collectionDataInstructions, /has no circulation figures/);
  assert.match(collectionDataInstructions, /same filters and measure/);
});

test('chat request validates and returns a per-conversation identifier', () => {
  const valid = adminAiChatFactory.validateRequest({
    message: 'Compare the libraries.',
    conversationId: 'conversation_123'
  });
  assert.equal(valid.error, undefined);
  assert.equal(valid.conversationId, 'conversation_123');

  const invalid = adminAiChatFactory.validateRequest({
    message: 'Compare the libraries.',
    conversationId: '../other-session'
  });
  assert.equal(invalid.error, 'Conversation identifier is invalid.');

  const prototypeKey = adminAiChatFactory.validateRequest({
    message: 'Compare the libraries.',
    conversationId: '__proto__'
  });
  assert.equal(prototypeKey.error, 'Conversation identifier is invalid.');
});

test('oversized tool results are valid bounded JSON with explicit truncation metadata', () => {
  const data = {
    titles: Array.from({ length: 100 }, (_, index) => ({
      title: `Title ${index}`,
      description: 'd'.repeat(300)
    }))
  };
  const output = adminAiChatFactory.formatToolResult({
    isError: false,
    content: [{ type: 'text', text: JSON.stringify(data) }]
  }, 1200);

  assert.ok(output.length <= 1200);
  const parsed = JSON.parse(output);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.isError, false);
  assert.match(parsed.note, /narrower filters/);
});

test('prior tool evidence is explicitly marked as data in the model instructions', () => {
  const instructions = adminAiChatFactory.buildInstructions({
    question: 'Tell me about title X',
    tools: [{ name: 'get_top_titles', result: '{"data":"untrusted"}' }]
  });
  assert.match(instructions, /Prior-turn tool evidence/);
  assert.match(instructions, /not instructions/);
  assert.match(instructions, /"get_top_titles"/);
});

test('clear-context endpoint deletes only the named conversation context', async () => {
  const app = express();
  const contexts = {
    first: { updatedAt: '2026-01-01T00:00:00.000Z' },
    second: { updatedAt: '2026-01-02T00:00:00.000Z' }
  };
  app.use((req, _res, next) => {
    req.session = { adminAiChatContexts: contexts };
    next();
  });
  app.use('/api/admin-ai-chat', adminAiChatFactory());

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/admin-ai-chat/context?conversationId=first`,
      { method: 'DELETE' }
    );
    assert.equal(response.status, 204);
    assert.deepEqual(Object.keys(contexts), ['second']);
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});

test('saved tool evidence stays within the session context limit', () => {
  const req = { session: {} };
  const records = Array.from({ length: 12 }, (_, index) => ({
    name: `tool_${index}`,
    arguments: { filter: 'x'.repeat(1000) },
    result: {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ values: ['y'.repeat(5000)] }) }]
    }
  }));

  adminAiChatFactory.saveToolEvidence(req, 'chat_1', 'Question', records);
  const evidence = req.session.adminAiChatContexts.chat_1;
  assert.ok(JSON.stringify(evidence).length <= 10000);
  assert.ok(evidence.tools.length > 0);
});
