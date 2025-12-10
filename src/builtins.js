// n3-builtins.js
//
// Builtins for the N3 reasoner.
// Currently supports a core subset of math and list builtins, based on:
// - Notation3 Builtin Functions (2023-07-03)  https://w3c.github.io/N3/reports/20230703/builtins.html
// - Cwm Builtins                             https://www.w3.org/2000/10/swap/doc/CwmBuiltins
//
// This module is *reasoner-agnostic*; it just knows how to evaluate builtin
// statements given an AST term + a bindings map.
//
// Integration pattern with the Engine:
// - When matching a rule antecedent triple whose predicate IRI is a builtin,
//   call `evaluateBuiltin(triple, bindings)`.
// - It returns an array of *extended* bindings (or [] if it fails).
// - Treat these results as “matches” for that triple, similar to unification
//   with facts.
//
// NOTE: For now we implement a practical subset of modes / directions.
//       Unsupported modes simply fail (return []), which is sound though
//       incomplete w.r.t. the full spec.
//
// ---------------------------------------------------------------------------

const XSD   = 'http://www.w3.org/2001/XMLSchema#';
const MATH  = 'http://www.w3.org/2000/10/swap/math#';
const LIST  = 'http://www.w3.org/2000/10/swap/list#';

// Simple named-node constructor, if you don't already have one handy.
function namedNode(value) {
  return { termType: 'NamedNode', value };
}

function literal(value, datatypeIRI = XSD + 'string', language = '') {
  return {
    termType: 'Literal',
    value: String(value),
    datatype: namedNode(datatypeIRI),
    language,
  };
}

// --- Helpers: term / binding handling --------------------------------------

function isVariable(term) {
  return term && term.termType === 'Variable';
}

function applyBindings(term, bindings) {
  if (!term) return term;
  if (term.termType === 'Variable') {
    const bound = bindings[term.value];
    return bound || term;
  }
  return term;
}

function termEquals(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.termType !== b.termType) return false;

  switch (a.termType) {
    case 'NamedNode':
    case 'BlankNode':
    case 'Variable':
      return a.value === b.value;

    case 'Literal':
      return (
        a.value === b.value &&
        ((a.datatype && a.datatype.value) || null) ===
          ((b.datatype && b.datatype.value) || null) &&
        (a.language || '') === (b.language || '')
      );

    case 'Collection': {
      const ae = a.elements || [];
      const be = b.elements || [];
      if (ae.length !== be.length) return false;
      for (let i = 0; i < ae.length; i++) {
        if (!termEquals(ae[i], be[i])) return false;
      }
      return true;
    }

    default:
      return false;
  }
}

// Merge bindings, checking consistency.
function mergeBindings(base, extra) {
  const out = { ...base };
  for (const [name, term] of Object.entries(extra)) {
    const existing = out[name];
    if (existing) {
      if (!termEquals(existing, term)) return null;
    } else {
      out[name] = term;
    }
  }
  return out;
}

// --- Helpers: numeric handling ---------------------------------------------

// Try to view a literal as a JS number + datatype IRI.
function toNumberTerm(term) {
  if (!term || term.termType !== 'Literal') return null;
  const dt = term.datatype && term.datatype.value;
  const lex = term.value;

  // Accept xsd:integer, xsd:decimal, xsd:double, xsd:float, or untyped numbers.
  const allowed = new Set([
    XSD + 'integer',
    XSD + 'decimal',
    XSD + 'double',
    XSD + 'float',
    undefined,
    null,
  ]);

  if (!allowed.has(dt)) return null;

  const n = Number(lex);
  if (Number.isNaN(n)) return null;

  // Very simple type heuristics: keep integer if it looks like one,
  // otherwise decimal.
  let outDT = dt;
  if (!outDT) {
    if (/^[+-]?\d+$/.test(lex)) {
      outDT = XSD + 'integer';
    } else {
      outDT = XSD + 'decimal';
    }
  }

  return { value: n, datatypeIRI: outDT };
}

function fromNumber(n, preferredDT = XSD + 'decimal') {
  if (preferredDT === XSD + 'integer' && Number.isInteger(n)) {
    return literal(String(n), XSD + 'integer');
  }
  // For now, default to decimal, stringified with JS's default formatting.
  return literal(String(n), preferredDT);
}

// Compare two numeric literals (after casting). Returns:
//   -1 if a < b, 0 if a == b, +1 if a > b, null on type error.
function compareNumeric(a, b) {
  const na = toNumberTerm(a);
  const nb = toNumberTerm(b);
  if (!na || !nb) return null;
  if (na.value < nb.value) return -1;
  if (na.value > nb.value) return +1;
  return 0;
}

// --- Helpers: list / collection handling -----------------------------------

function isCollection(term) {
  return term && term.termType === 'Collection' && Array.isArray(term.elements);
}

function collectionElements(term) {
  return isCollection(term) ? term.elements : null;
}

function collectionFromElements(elements) {
  return { termType: 'Collection', elements: elements.slice() };
}

// --- Builtin registry ------------------------------------------------------

const builtinRegistry = new Map();

// Utility to register a builtin.
function registerBuiltin(iri, fn) {
  builtinRegistry.set(iri, fn);
}

// Public: check if a predicate IRI is a builtin.
export function isBuiltinIRI(iri) {
  return builtinRegistry.has(iri);
}

// Public: evaluate a builtin triple under current bindings.
// Returns an array of *extended* binding objects.
export function evaluateBuiltin(triple, bindings) {
  const pred = triple.predicate;
  if (!pred || pred.termType !== 'NamedNode') return [];
  const fn = builtinRegistry.get(pred.value);
  if (!fn) return [];

  const s = applyBindings(triple.subject, bindings);
  const o = applyBindings(triple.object, bindings);

  return fn(s, o, bindings);
}

// ---------------------------------------------------------------------------
// MATH BUILTINS
// (subset)
// ---------------------------------------------------------------------------

// math:sum  — ( n1 n2 ... ) -> sum
registerBuiltin(MATH + 'sum', function math_sum(subject, object, bindings) {
  const list = collectionElements(subject);
  if (!list) return [];

  const nums = [];
  for (const el of list) {
    const n = toNumberTerm(el);
    if (!n) return []; // type error -> builtin fails
    nums.push(n);
  }

  if (nums.length === 0) return [];

  const sum = nums.reduce((acc, n) => acc + n.value, 0);
  // For now, use datatype of first element as output type.
  const out = fromNumber(sum, nums[0].datatypeIRI);

  if (isVariable(object)) {
    const name = object.value;
    const extra = { [name]: out };
    const merged = mergeBindings(bindings, extra);
    return merged ? [merged] : [];
  }

  // object is ground: check equality
  if (termEquals(object, out)) return [bindings];
  return [];
});

// math:difference — ( a b ) -> a - b
registerBuiltin(MATH + 'difference', function math_difference(subject, object, bindings) {
  const list = collectionElements(subject);
  if (!list || list.length !== 2) return [];

  const n1 = toNumberTerm(list[0]);
  const n2 = toNumberTerm(list[1]);
  if (!n1 || !n2) return [];

  const diff = n1.value - n2.value;
  const out = fromNumber(diff, n1.datatypeIRI);

  if (isVariable(object)) {
    const extra = { [object.value]: out };
    const merged = mergeBindings(bindings, extra);
    return merged ? [merged] : [];
  }

  if (termEquals(object, out)) return [bindings];
  return [];
});

// Generic comparison helper for math:equalTo, notEqualTo, greaterThan, ...
function numericCompareBuiltin(subject, object, bindings, comparator) {
  // subject and object should both be literals (after binding).
  if (isVariable(subject) || isVariable(object)) {
    // Minimal support: both sides must be ground for now.
    return [];
  }

  const cmp = compareNumeric(subject, object);
  if (cmp === null) return [];

  if (comparator(cmp)) {
    return [bindings];
  }
  return [];
}

// math:equalTo — s == o
registerBuiltin(MATH + 'equalTo', function math_equalTo(s, o, b) {
  return numericCompareBuiltin(s, o, b, (cmp) => cmp === 0);
});

// math:notEqualTo — s != o
registerBuiltin(MATH + 'notEqualTo', function math_notEqualTo(s, o, b) {
  return numericCompareBuiltin(s, o, b, (cmp) => cmp !== 0);
});

// math:greaterThan — s > o
registerBuiltin(MATH + 'greaterThan', function math_greaterThan(s, o, b) {
  return numericCompareBuiltin(s, o, b, (cmp) => cmp === 1);
});

// math:lessThan — s < o
registerBuiltin(MATH + 'lessThan', function math_lessThan(s, o, b) {
  return numericCompareBuiltin(s, o, b, (cmp) => cmp === -1);
});

// math:notGreaterThan — s <= o
registerBuiltin(MATH + 'notGreaterThan', function math_notGreaterThan(s, o, b) {
  return numericCompareBuiltin(s, o, b, (cmp) => cmp === -1 || cmp === 0);
});

// math:notLessThan — s >= o
registerBuiltin(MATH + 'notLessThan', function math_notLessThan(s, o, b) {
  return numericCompareBuiltin(s, o, b, (cmp) => cmp === 0 || cmp === 1);
});

// math:negation — s -> -s
registerBuiltin(MATH + 'negation', function math_negation(subject, object, bindings) {
  if (isVariable(subject)) return [];

  const ns = toNumberTerm(subject);
  if (!ns) return [];

  const neg = -ns.value;
  const out = fromNumber(neg, ns.datatypeIRI);

  if (isVariable(object)) {
    const extra = { [object.value]: out };
    const merged = mergeBindings(bindings, extra);
    return merged ? [merged] : [];
  }

  if (termEquals(object, out)) return [bindings];
  return [];
});

// ---------------------------------------------------------------------------
// LIST BUILTINS
// (subset)
// ---------------------------------------------------------------------------

// list:first — first element of list
registerBuiltin(LIST + 'first', function list_first(subject, object, bindings) {
  const elems = collectionElements(subject);
  if (!elems || elems.length === 0) return [];

  const first = elems[0];

  if (isVariable(object)) {
    const extra = { [object.value]: first };
    const merged = mergeBindings(bindings, extra);
    return merged ? [merged] : [];
  }

  if (termEquals(object, first)) return [bindings];
  return [];
});

// list:last — last element of list
registerBuiltin(LIST + 'last', function list_last(subject, object, bindings) {
  const elems = collectionElements(subject);
  if (!elems || elems.length === 0) return [];

  const last = elems[elems.length - 1];

  if (isVariable(object)) {
    const extra = { [object.value]: last };
    const merged = mergeBindings(bindings, extra);
    return merged ? [merged] : [];
  }

  if (termEquals(object, last)) return [bindings];
  return [];
});

// list:length — length of list (xsd:integer)
registerBuiltin(LIST + 'length', function list_length(subject, object, bindings) {
  const elems = collectionElements(subject);
  if (!elems) return [];

  const lenLit = literal(String(elems.length), XSD + 'integer');

  if (isVariable(object)) {
    const extra = { [object.value]: lenLit };
    const merged = mergeBindings(bindings, extra);
    return merged ? [merged] : [];
  }

  if (termEquals(object, lenLit)) return [bindings];
  return [];
});

// list:member — subject list contains object
registerBuiltin(LIST + 'member', function list_member(subject, object, bindings) {
  const elems = collectionElements(subject);
  if (!elems) return [];

  const results = [];

  if (isVariable(object)) {
    const varName = object.value;
    for (const el of elems) {
      const extra = { [varName]: el };
      const merged = mergeBindings(bindings, extra);
      if (merged) results.push(merged);
    }
    return results;
  }

  // object is ground (or already bound)
  for (const el of elems) {
    if (termEquals(el, object)) {
      return [bindings];
    }
  }
  return [];
});

// list:in — subject is member of object list (dual of member)
registerBuiltin(LIST + 'in', function list_in(subject, object, bindings) {
  const elems = collectionElements(object);
  if (!elems) return [];

  const results = [];

  if (isVariable(subject)) {
    const varName = subject.value;
    for (const el of elems) {
      const extra = { [varName]: el };
      const merged = mergeBindings(bindings, extra);
      if (merged) results.push(merged);
    }
    return results;
  }

  // subject is ground
  for (const el of elems) {
    if (termEquals(el, subject)) {
      return [bindings];
    }
  }
  return [];
});

// list:append — concat list-of-lists into one list
//
// Supported mode (so far):
//   - Subject = ground Collection of ground Collections
//   - Object  = variable OR ground Collection equal to concatenation
registerBuiltin(LIST + 'append', function list_append(subject, object, bindings) {
  const parts = collectionElements(subject);
  if (!parts) return [];

  const concatenated = [];

  for (const p of parts) {
    const elems = collectionElements(p);
    if (!elems) return []; // unsupported pattern -> fail
    concatenated.push(...elems);
  }

  const outList = collectionFromElements(concatenated);

  if (isVariable(object)) {
    const extra = { [object.value]: outList };
    const merged = mergeBindings(bindings, extra);
    return merged ? [merged] : [];
  }

  if (termEquals(object, outList)) return [bindings];
  return [];
});

// list:memberAt — subject list, object is ( index value )
registerBuiltin(LIST + 'memberAt', function list_memberAt(subject, object, bindings) {
  const elems = collectionElements(subject);
  if (!elems) return [];

  const pair = collectionElements(object);
  if (!pair || pair.length !== 2) return [];

  const idxTerm = pair[0];
  const valTerm = pair[1];

  const idxNum = toNumberTerm(idxTerm);
  if (!idxNum || idxNum.datatypeIRI !== XSD + 'integer') return [];

  const idx = idxNum.value;
  if (idx < 0 || idx >= elems.length) return [];

  const actualVal = elems[idx];

  const results = [];

  // index must already be concrete here (no vars). We only handle valTerm:
  if (isVariable(valTerm)) {
    const extra = { [valTerm.value]: actualVal };
    const merged = mergeBindings(bindings, extra);
    if (merged) results.push(merged);
    return results;
  }

  // both index & value concretely given
  if (termEquals(valTerm, actualVal)) return [bindings];
  return [];
});

// ---------------------------------------------------------------------------
// Expose namespaces (optional convenience)
// ---------------------------------------------------------------------------

export const BuiltinNS = {
  XSD,
  MATH,
  LIST,
};
