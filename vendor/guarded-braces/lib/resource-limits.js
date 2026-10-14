'use strict';

// Independent of caller options: limits protect all recursive consumers,
// including callers that supply an AST instead of using the parser.
const MAX_NESTING = 100;
const MAX_AST_DEPTH = MAX_NESTING + 1; // Includes the final leaf below a container.
const MAX_AST_NODES = 20002; // At most two nodes per existing 10,000-character cap.

const fail = reason => {
  const error = new SyntaxError(`Brace resource limit exceeded: ${reason}`);
  error.code = 'ERR_BRACES_RESOURCE_LIMIT';
  throw error;
};

exports.assertNesting = depth => {
  if (depth > MAX_NESTING) fail('nesting exceeds 100 containers');
};

exports.assertAst = ast => {
  const pending = [{ node: ast, depth: 0, exit: false }];
  const active = new WeakSet();
  const parentsChecked = new WeakSet();
  let count = 0;

  while (pending.length) {
    const { node, depth, exit } = pending.pop();
    if (node === null || typeof node !== 'object') {
      throw new TypeError('Expected a brace AST node');
    }
    if (exit) {
      active.delete(node);
      continue;
    }
    if (active.has(node)) fail('cyclic child graph');
    if (depth > MAX_AST_DEPTH) fail('AST nesting exceeds 100 containers');
    if (++count > MAX_AST_NODES) fail('AST exceeds node budget');

    // expand() also walks parent links. Child-only checks cannot protect a
    // direct AST with a separate cyclic or excessively deep parent chain.
    if (!parentsChecked.has(node)) {
      const seen = new WeakSet();
      let parent = node;
      let length = 0;
      while (parent && typeof parent === 'object') {
        if (seen.has(parent)) fail('cyclic parent graph');
        if (++length > MAX_AST_DEPTH + 1) fail('parent chain exceeds nesting budget');
        seen.add(parent);
        parent = parent.parent;
      }
      parentsChecked.add(node);
    }

    if (node.nodes) {
      if (!Array.isArray(node.nodes)) throw new TypeError('Expected an AST nodes array');
      if (node.nodes.length > MAX_AST_NODES - count) fail('AST exceeds node budget');
      active.add(node);
      pending.push({ node, depth, exit: true });
      for (let i = node.nodes.length - 1; i >= 0; i--) {
        pending.push({ node: node.nodes[i], depth: depth + 1, exit: false });
      }
    }
  }
};
