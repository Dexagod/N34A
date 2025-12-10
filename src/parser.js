// n3-parser.js
//
// Minimal Notation3 parser (restricted subset) producing RDF/JS-like terms.
// - Only full IRIs (<...>); NO prefixed names in AST
// - Supports: @base, IRIs, blank nodes, literals, numbers, booleans
// - Supports: a, =, =>, <= shorthands as verbs
// - No formulas, paths, lists, prefix directives, or property lists.
//

// ---- Minimal RDF/JS-style DataFactory --------------------------------------

const runConstantId = crypto.randomUUID().substring(0,6) 

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const LOG = 'http://www.w3.org/2000/10/swap/log#';

export const DefaultDataFactory = {
    namedNode(value) {
        return { termType: 'NamedNode', value: String(value) };
    },
    
    blankNode(value) {
        return { termType: 'BlankNode', value: String(value) };
    },
    
    literal(value, languageOrDatatype) {
        if (!languageOrDatatype) {
            return {
                termType: 'Literal',
                value: String(value),
                language: '',
                datatype: { termType: 'NamedNode', value: XSD + 'string' },
            };
        }
        
        if (typeof languageOrDatatype === 'string') {
            // Language-tagged literal
            return {
                termType: 'Literal',
                value: String(value),
                language: languageOrDatatype,
                datatype: { termType: 'NamedNode', value: XSD + 'string' },
            };
        }
        
        // Datatyped literal
        return {
            termType: 'Literal',
            value: String(value),
            language: '',
            datatype: languageOrDatatype,
        };
    },
    
    variable(value) {
        return { termType: 'Variable', value: String(value) };
    },
    
    defaultGraph() {
        return { termType: 'DefaultGraph', value: '' };
    },
    
    triple(subject, predicate, object, graph) {
        return {
            subject,
            predicate,
            object,
            // todo: removed graph for test, decide if keep or not!
            // graph: graph || DefaultDataFactory.defaultGraph(),
        };
    }
};

// ---- Tokenizer -------------------------------------------------------------

function tokenize(input) {
    const tokens = [];
    let i = 0;
    let line = 1;
    let col = 1;
    
    function advance(n = 1) {
        while (n-- > 0 && i < input.length) {
            const ch = input[i++];
            if (ch === '\n') {
                line++;
                col = 1;
            } else {
                col++;
            }
        }
    }
    
    function add(type, value = null) {
        tokens.push({ type, value, line, col });
    }
    
    function peek(offset = 0) {
        return input[i + offset] || '';
    }
    
    function isWS(ch) {
        return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
    }
    
    function isDigit(ch) {
        return ch >= '0' && ch <= '9';
    }
    
    function readWhile(pred) {
        let start = i;
        while (i < input.length && pred(input[i])) advance();
        return input.slice(start, i);
    }
    
    function isNameStart(ch) {
        return /[A-Za-z_]/.test(ch);
    }
    
    function isNameChar(ch) {
        return /[A-Za-z0-9_]/.test(ch);
    }
    
    function readIRI() {
        // Assumes current char is '<'
        const startLine = line;
        const startCol = col;
        advance(); // consume '<'
        let value = '';
        while (i < input.length) {
            const ch = input[i];
            if (ch === '>') {
                advance();
                add('IRIREF', value);
                return;
            }
            if (ch === '\n' || ch === '\r') {
                throw new Notation3ParsingError(
                    `Unterminated IRI`, startLine, startCol
                );
            }
            value += ch;
            advance();
        }
        throw new Notation3ParsingError(`Unterminated IRI`, startLine, startCol);
    }
    
    function readString(quote) {
        const triple = input.slice(i, i + 3) === quote.repeat(3);
        const startLine = line;
        const startCol = col;
        
        if (triple) {
            advance(3); // ''' or """
            let raw = '';
            while (i < input.length) {
                const ch = input[i];
                if (ch === '\\') {
                    raw += ch;
                    advance();
                    const esc = input[i];
                    if (!esc) break;
                    raw += esc;
                    advance();
                    continue;
                }
                if (input.slice(i, i + 3) === quote.repeat(3)) {
                    advance(3);
                    add('STRING', unescapeString(raw));
                    return;
                }
                raw += ch;
                advance();
            }
            throw new Notation3ParsingError(
                `Unterminated long string`, startLine, startCol
            );
        } else {
            advance(); // opening quote
            let raw = '';
            while (i < input.length) {
                const ch = input[i];
                if (ch === '\\') {
                    raw += ch;
                    advance();
                    const esc = input[i];
                    if (!esc) break;
                    raw += esc;
                    advance();
                    continue;
                }
                if (ch === quote) {
                    advance();
                    add('STRING', unescapeString(raw));
                    return;
                }
                if (ch === '\n' || ch === '\r') {
                    throw new Notation3ParsingError(
                        `Unterminated string`, startLine, startCol
                    );
                }
                raw += ch;
                advance();
            }
            throw new Notation3ParsingError(
                `Unterminated string`, startLine, startCol
            );
        }
    }
    
    function unescapeString(raw) {
        let out = '';
        for (let j = 0; j < raw.length; j++) {
            const ch = raw[j];
            if (ch !== '\\') {
                out += ch;
                continue;
            }
            const esc = raw[++j];
            if (esc === undefined) {
                out += '\\';
                break;
            }
            switch (esc) {
                case 't': out += '\t'; break;
                case 'b': out += '\b'; break;
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 'f': out += '\f'; break;
                case '"': out += '"'; break;
                case "'": out += "'"; break;
                case '\\': out += '\\'; break;
                case 'u': {
                    const hex = raw.slice(j + 1, j + 5);
                    if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
                        throw new Notation3ParsingError(`Invalid \\u escape: \\u${hex}`);
                    }
                    out += String.fromCharCode(parseInt(hex, 16));
                    j += 4;
                    break;
                }
                case 'U': {
                    const hex = raw.slice(j + 1, j + 9);
                    if (!/^[0-9A-Fa-f]{8}$/.test(hex)) {
                        throw new Notation3ParsingError(`Invalid \\U escape: \\U${hex}`);
                    }
                    out += String.fromCodePoint(parseInt(hex, 16));
                    j += 8;
                    break;
                }
                default:
                out += esc;
            }
        }
        return out;
    }
    
    function readLangOrDirective() {
        // We are at '@'
        if (input.slice(i, i + 7).toLowerCase() === '@prefix') {
            advance(7);
            add('AT_PREFIX');
            return;
        }
        if (input.slice(i, i + 5).toLowerCase() === '@base') {
            advance(5);
            add('AT_BASE');
            return;
        }
        // Language tag
        advance(); // '@'
        const value = readWhile(ch =>
            /[A-Za-z0-9-]/.test(ch)
        );
        if (!value) {
            throw new Notation3ParsingError(`Invalid language tag`, line, col);
        }
        add('LANGTAG', value);
    }
    
    function readNumber() {
        const start = i;
        let sawDot = false;
        let sawExp = false;

        // Case 1: leading '.' for numbers like ".5"
        if (peek() === '.' && isDigit(peek(1))) {
            sawDot = true;
            advance(); // consume '.'
            while (isDigit(peek())) advance();
        } else {
            // digits before optional dot
            while (isDigit(peek())) advance();

            // Only treat '.' as part of the number if it is followed by a digit.
            if (peek() === '.' && isDigit(peek(1))) {
                sawDot = true;
                advance(); // consume '.'
                while (isDigit(peek())) advance();
            }
            // else: leave '.' in the stream so the main loop will tokenise it as DOT
        }

        // Optional exponent part
        if (peek() === 'e' || peek() === 'E') {
            sawExp = true;
            advance();
            if (peek() === '+' || peek() === '-') advance();
            if (!isDigit(peek())) {
                throw new Notation3ParsingError(`Invalid exponent`, line, col);
            }
            while (isDigit(peek())) advance();
        }

        const raw = input.slice(start, i);
        const type = sawExp ? 'DOUBLE' : (sawDot ? 'DECIMAL' : 'INTEGER');
        add(type, raw);
        return true;
    }

    
    function readIdentifier() {
        const id = readWhile(isNameChar);
        const upper = id.toUpperCase();
        if (upper === 'TRUE' || upper === 'FALSE') {
            add('BOOLEAN', upper.toLowerCase());
            return;
        }
        // We only care about bare BASE/PREFIX if you ever want, but for now ignore.
        add('IDENT', id);
    }
    
    while (i < input.length) {
        let ch = input[i];
        
        if (isWS(ch)) {
            advance();
            continue;
        }
        
        if (ch === '#') {
            // Comment until end of line
            while (i < input.length && input[i] !== '\n' && input[i] !== '\r') {
                advance();
            }
            continue;
        }
        
        if (ch === '<') {
            readIRI();
            continue;
        }
        
        if (ch === '"' || ch === "'") {
            readString(ch);
            continue;
        }
        
        if (ch === '@') {
            readLangOrDirective();
            continue;
        }
        
        if (ch === '_' && peek(1) === ':') {
            const start = i;
            advance(2); // "_:"
            const label = readWhile(c => /[A-Za-z0-9._-]/.test(c));
            if (!label) {
                throw new Notation3ParsingError(`Invalid blank node label`, line, col);
            }
            add('BLANK_NODE_LABEL', label);
            continue;
        }
        
        if (ch === '[' && peek(1) === ']' ) {
            advance(2);
            add('ANON', null);
            continue;
        }
        
        if (ch === '?') {
            advance();
            const name = readWhile(isNameChar);
            if (!name) {
                throw new Notation3ParsingError(`Invalid variable`, line, col);
            }
            add('QUICK_VAR', name);
            continue;
        }

        if (ch === '^') {
            if (peek(1) === '^') {
                advance(2);
                add('HATHAT')
                continue;
            } else {
                advance(); add('CARET'); continue; 
            }
        }
        
        // Punctuation and operators
        if (ch === '.') { advance(); add('DOT'); continue; }
        if (ch === ';') { advance(); add('SEMI'); continue; }
        if (ch === ',') { advance(); add('COMMA'); continue; }
        if (ch === '(') { advance(); add('LPAREN'); continue; }
        if (ch === ')') { advance(); add('RPAREN'); continue; }
        if (ch === '{') { advance(); add('LBRACE'); continue; }
        if (ch === '}') { advance(); add('RBRACE'); continue; }
        if (ch === '[') { advance(); add('LBRACKET'); continue; }
        if (ch === ']') { advance(); add('RBRACKET'); continue; }
        if (ch === '!') { advance(); add('BANG'); continue; }
        if (ch === ':') { advance(); add('COLON'); continue; }
        
        // Multi-char verb operators: =>, <=, <-
        if (ch === '=' && peek(1) === '>') {
            advance(2);
            add('ARROW_IMPLIES');
            continue;
        }
        if (ch === '<' && peek(1) === '=') {
            advance(2);
            add('ARROW_IMPLIEDBY');
            continue;
        }
        if (ch === '<' && peek(1) === '-') {
            advance(2);
            add('ARROW_LEFT');
            continue;
        }
        
        // Numbers: digit or "." followed by digit
        if (isDigit(ch) || (ch === '.' && isDigit(peek(1)))) {
            const ok = readNumber();
            if (!ok) {
                // treat as DOT handled above, but we've already tried; should not happen
                add('DOT');
            }
            continue;
        }
        
        // Identifiers / keywords (a, has, is, of, BASE, PREFIX...)
        if (isNameStart(ch)) {
            const start = i;
            readIdentifier();
            continue;
        }
        
        throw new Notation3ParsingError(`Unexpected character '${ch}'`, line, col);
    }
    
    tokens.push({ type: 'EOF', value: null, line, col });
    return tokens;
}

// ---- Parser ---------------------------------------------------------------

class Parser {
    constructor(tokens, options = {}) {
        this.tokens = tokens;
        this.pos = 0;
        this.baseIRI = options.baseIRI || null;
        this.factory = options.factory || DefaultDataFactory;
        this.triples = [];
        this.blankNodeCounter = 0;

        // NEW: quantifier info for the *document* graph
        // universals: ?x, ?y, ... (by *name* -> term)
        this.docUniversals = new Map();
        
        // existentials: blank nodes at top level (Set of terms)
        this.docExistentials = new Set();

        // NEW: where to send triples (top-level or a formula)
        this.tripleSinkStack = [this.triples];

        // NEW: stack of formula contexts (for existentials)
        // each context: { triples: Triple[], existentials: Set<BlankNode> }
        this.formulaContextStack = [];

        // NEW: stack of bnode label environments (per graph)
        // each env: Map<labelString, BlankNode>
        this.bnodeLabelEnvStack = [new Map()];

        // Existing: prefixes etc. (you already added this earlier)
        this.prefixes = Object.create(null);
    }
    
    current() {
        return this.tokens[this.pos];
    }
    
    lookahead(offset = 1) {
        return this.tokens[this.pos + offset] || this.tokens[this.tokens.length - 1];
    }
    
    match(type) {
        return this.current().type === type;
    }
    
    consume(type) {
        const t = this.current();
        if (t.type !== type) {
            throw new Notation3ParsingError(
                `Expected ${type} but found ${t.type}`, t.line, t.col
            );
        }
        this.pos++;
        return t;
    }
    
    consumeIf(type) {
        if (this.match(type)) {
            return this.tokens[this.pos++];
        }
        return null;
    }
    
    isEOF() {
        return this.current().type === 'EOF';
    }
    
    // ---- High-level: n3Doc --------------------------------------------------
    
    parseDocument() {
        while (!this.isEOF()) {
            // skip empty segments (e.g., trailing comments)
            if (this.match('EOF')) break;
            
            if (this.match('AT_BASE') || this.match('AT_PREFIX')) {
                this.parseN3Directive();
                this.consume('DOT');
            } else {
                this.parseTriples();
                this.consume('DOT');
            }
        }
        return {
            termType: 'Document',
            baseIRI: this.baseIRI,
            prefixes: this.prefixes,
            universals: Array.from(this.docUniversals.values()),
            existentials: Array.from(this.docExistentials),
            triples: this.triples,
        };
    }
    
    // ---- Directives: @base / @prefix ---------------------------------------
    
    parseN3Directive() {
        if (this.match('AT_BASE')) {
            this.consume('AT_BASE');
            const iriTok = this.consume('IRIREF');
            this.baseIRI = iriTok.value;
            return;
        }
        
        if (this.match('AT_PREFIX')) {
            this.consume('AT_PREFIX');
            
            // PNAME_NS ::= PN_PREFIX? ":"
            // Here we approximate: IDENT? COLON
            let prefixName = '';
            
            // Case 1: non-empty prefix, e.g. "@prefix ex: <http://example.org/> ."
            if (this.match('IDENT')) {
                const idTok = this.consume('IDENT'); // "ex"
                prefixName = idTok.value;
                if (this.match('COLON')) {
                    this.consume('COLON');
                }
            }
            // Case 2: empty prefix, e.g. "@prefix : <#> ."
            else if (this.match('COLON')) {
                this.consume('COLON');
                prefixName = ''; // default prefix
            } else {
                const t = this.current();
                throw new Notation3ParsingError(
                    `Expected prefix name or ':' after @prefix`, t.line, t.col
                );
            }
            
            const iriTok = this.consume('IRIREF');
            // Resolve relative prefix IRI against @base if set
            const iri = this.resolveIRI(iriTok.value);
            this.prefixes[prefixName] = iri;
            
            return;
        }
        
        throw new Notation3ParsingError('Unknown directive');
    }
    
    
    // ---- Triples ------------------------------------------------------------
    
    parseTriples() {
        const subject = this.parseExpression();
        
        // Optional predicateObjectList (grammar says '?', but in practice we require one)
        if (
            this.match('DOT') ||
            this.match('RBRACE') ||
            this.match('RBRACKET') ||
            this.match('EOF')
        ) {
            // No predicateObjectList – we just ignore dangling subject.
            return;
        }
        
        this.parsePredicateObjectList(subject);
    }
    
    parsePredicateObjectList(subject) {
        while (true) {
            const { predicate, inverse } = this.parseVerb();
            this.parseObjectList(subject, predicate, inverse);
            
            if (!this.match('SEMI')) break;
            // consume at least one ';'
            while (this.consumeIf('SEMI')) {
                // allow trailing ';' with no further verb
                if (
                    this.match('DOT') ||
                    this.match('RBRACE') ||
                    this.match('RBRACKET') ||
                    this.match('EOF')
                ) {
                    return;
                }
            }
        }
    }
    
    parseObjectList(subject, predicate, inverse) {
        while (true) {
            const obj = this.parseExpression();
            if (inverse) {
                this.emitTriple(obj, predicate, subject);
            } else {
                this.emitTriple(subject, predicate, obj);
            }
            
            if (!this.match('COMMA')) break;
            this.consume('COMMA');
        }
    }
    
    emitTriple(subject, predicate, object) {
        const q = this.factory.triple(subject, predicate, object);
        const sink = this.tripleSinkStack[this.tripleSinkStack.length - 1];
        sink.push(q);
    }
    
    // ---- Verb (predicates, shorthands) -------------------------------------
    
    parseVerb() {
        // verb ::= predicate | "a" | "=" | "<=" | "=>"
        // We *do not* support "has" / "is ... of" here (minimal subset).
        
        const t = this.current();
        
        // Shorthands
        if (t.type === 'IDENT' && t.value === 'a') {
            this.consume('IDENT');
            return {
                predicate: this.factory.namedNode(RDF + 'type'),
                inverse: false
            };
        }
        
        if (t.type === 'ARROW_IMPLIES') {
            this.consume('ARROW_IMPLIES');
            return {
                predicate: this.factory.namedNode(LOG + 'implies'),
                inverse: false
            };
        }
        
        if (t.type === 'ARROW_IMPLIEDBY') {
            this.consume('ARROW_IMPLIEDBY');
            return {
                predicate: this.factory.namedNode(LOG + 'impliedBy'),
                inverse: false
            };
        }
        
        if (t.type === 'IDENT' && t.value === '=') {
            // Not normally lexed this way, so we accept '=' via IDENT fallback if needed
            this.consume('IDENT');
            return {
                predicate: this.factory.namedNode(OWL + 'sameAs'),
                inverse: false
            };
        }
        
        if (t.type === 'IDENT' && (t.value === 'has' || t.value === 'is')) {
            throw new Notation3ParsingError('"has" / "is ... of" verbs are not implemented in this minimal parser');
        }
        
        // Fallback: predicate := expression | ("<-" expression)
        let inverse = false;
        if (this.match('ARROW_LEFT')) {
            // "<-" expression  (this would be inverse predicate; we handle as such)
            this.consume('ARROW_LEFT');
            inverse = true;
        }
        const term = this.parseExpression();
        if (term.termType !== 'NamedNode') {
            throw new Notation3ParsingError('Predicate must be an IRI (NamedNode) in this minimal subset');
        }
        return { predicate: term, inverse };
    }
    
    // ---- Expressions --------------------------------------------------------
    
    parseExpression() {
        // expression ::= path
        // path ::= pathItem (("!" path) | ("^" path))?
        // Minimal: we support only single pathItem, no "!" or "^".
        const item = this.parsePathItem();
        
        if (this.match('BANG') || this.match('CARET')) {
            throw new Notation3ParsingError('Path operators "!" and "^" are not implemented in this minimal parser');
        }
        
        return item;
    }
    
    parsePathItem() {
        const t = this.current();

        // --- IRIREF <http://...> ---
        if (t.type === 'IRIREF') {
            this.consume('IRIREF');
            const iri = this.resolveIRI(t.value);
            return this.factory.namedNode(iri);
        }

        // --- prefixedName: ex:foo or ex: (using @prefix mappings) ---
        if (t.type === 'IDENT' && this.lookahead().type === 'COLON') {
            const prefixTok = this.consume('IDENT');   // "ex"
            this.consume('COLON');                     // ":"

            const prefixName = prefixTok.value;
            const base = this.prefixes[prefixName];
            if (!base) {
                throw new Notation3ParsingError(`Unknown prefix "${prefixName}"`, t.line, t.col);
            }

            let local = '';
            if (this.match('IDENT')) {
            local = this.consume('IDENT').value;     // "foo"
            }

            const iri = base + local;
            return this.factory.namedNode(iri);
        }

        // --- default prefix: :foo ---
        if (t.type === 'COLON') {
            this.consume('COLON');

            if (!this.match('IDENT')) {
            const tt = this.current();
            throw new Notation3ParsingError(
                `Expected local name after ':'`, tt.line, tt.col
            );
            }

            const local = this.consume('IDENT').value;
            const base = this.prefixes[''];
            if (!base) {
            throw new Notation3ParsingError('Default prefix ":" is not defined');
            }

            const iri = base + local;
            return this.factory.namedNode(iri);
        }

        // --- NEW: collections (N3 lists) ---
        if (t.type === 'LPAREN') {
            return this.parseCollection();
        }

        // --- existing cases: blank nodes, vars, literals, numbers, booleans ---
        if (t.type === 'BLANK_NODE_LABEL') {
            this.consume('BLANK_NODE_LABEL');
            return this.createLabeledBlankNode(t.value);
        }

        if (t.type === 'ANON') {
            this.consume('ANON');
            return this.createBlankNode();
        }

        if (t.type === 'QUICK_VAR') {
            this.consume('QUICK_VAR');
            const v = this.factory.variable(t.value);
            this.registerVariable(v);
            return v;
        }

        if (t.type === 'STRING') {
            return this.parseRdfLiteral();
        }

        if (t.type === 'INTEGER' || t.type === 'DECIMAL' || t.type === 'DOUBLE') {
            return this.parseNumericLiteral();
        }

        if (t.type === 'BOOLEAN') {
            this.consume('BOOLEAN');
            const datatype = this.factory.namedNode(XSD + 'boolean');
            return this.factory.literal(t.value, datatype);
        }

        // List terms
        if (t.type === 'LBRACKET') {
            return this.parseBlankNodePropertyList();
        }

        // Formua terms
        if (t.type === 'LBRACE') {
            return this.parseFormula();
        }

        throw new Notation3ParsingError(
            `Unexpected token ${t.type === "IDENT" ? t.value : t.type} in expression`, t.line, t.col
        );
    }

    
    // collection ::= "(" object* ")"
    // N3-style List term, *not* RDF Collections here.
    // We represent it as:
    //   { termType: 'List', elements: [ term1, term2, ... ] }
    parseCollection() {
        this.consume('LPAREN');

        const items = [];
        while (!this.match('RPAREN')) {
            if (this.match('EOF')) {
                const t = this.current();
                throw new Notation3ParsingError(`Unterminated list starting`);
            }
            // object ::= expression in this subset
            const item = this.parseExpression();
            items.push(item);
        }

        this.consume('RPAREN');

        return {
            termType: 'List',
            elements: items,
        };
    }

    // blankNodePropertyList ::= "[" predicateObjectList "]"
    parseBlankNodePropertyList() {
        const start = this.current();
        this.consume('LBRACKET');

        // fresh blank node that will be the subject of the inner predicateObjectList
        const bn = this.createBlankNode();

        // In the grammar, there must be a predicateObjectList, but ANON ("[]")
        // is lexed as a single ANON token, so we won't see "LBRACKET RBRACKET" here.
        // Still, guard for RBRACKET just in case.
        if (!this.match('RBRACKET')) {
            this.parsePredicateObjectList(bn);
        }

        this.consume('RBRACKET');
        return bn;
    }

    // formula ::= "{" formulaContent? "}"
    // We parse the inside as a mini n3Doc, but:
    // - triples go to a local sink
    // - blank nodes created here are local existentials of this formula
    parseFormula() {
        const start = this.current();
        this.consume('LBRACE');

        const ctx = {
            triples: [],
            existentials: new Set()
        };

        // enter formula context
        this.formulaContextStack.push(ctx);
        this.tripleSinkStack.push(ctx.triples);
        this.bnodeLabelEnvStack.push(new Map());

        // formulaContent? -- sequence of statements/directives until "}"
        while (!this.match('RBRACE') && !this.match('EOF')) {
            if (this.match('AT_BASE') || this.match('AT_PREFIX')) {
                // reuse directive parsing; affects global/base prefixes
                this.parseN3Directive();
                this.consumeIf('DOT');   // dot is optional inside {...}
            } else {
                this.parseTriples();
                this.consumeIf('DOT');   // allow trailing "." or not
            }
        }

        if (!this.match('RBRACE')) {
            throw new Notation3ParsingError(
                `Unterminated formula`, start.line, start.col
            );
        }

        this.consume('RBRACE');

        // leave formula context
        this.bnodeLabelEnvStack.pop();
        this.tripleSinkStack.pop();
        this.formulaContextStack.pop();

        return {
            termType: 'Formula',
            // Implicit universal quantification is global in N3,
            // so graph terms from "{ ... }" get no local universals.
            universals: [],
            // Existentials local to this graph term (blank nodes created inside)
            existentials: Array.from(ctx.existentials),
            // Triples inside the { ... }
            triples: ctx.triples
        };
    }

    // ---- Literals -------------------------------------

    parseRdfLiteral() {
        const strTok = this.consume('STRING');
        let language = '';
        let datatypeIRI = null;

        // "foo"@en
        if (this.match('LANGTAG')) {
            const langTok = this.consume('LANGTAG');
            language = langTok.value;
        }
        // "foo"^^xsd:Date  or  "foo"^^<http://...>
        else if (this.match('HATHAT')) {
            this.consume('HATHAT');
            datatypeIRI = this.parseDatatypeIri();
        }

        if (datatypeIRI) {
            // Datatyped literal
            const dtNode = this.factory.namedNode(datatypeIRI);
            return this.factory.literal(strTok.value, dtNode);
        }

        if (language) {
            // Language-tagged literal
            return this.factory.literal(strTok.value, language);
        }

        // Plain / xsd:string literal
        return this.factory.literal(strTok.value);
    }

    parseNumericLiteral() {
        const t = this.current();
        this.pos++;
        let datatypeIRI;
        if (t.type === 'INTEGER') {
            datatypeIRI = XSD + 'integer';
        } else if (t.type === 'DECIMAL') {
            datatypeIRI = XSD + 'decimal';
        } else {
            datatypeIRI = XSD + 'double';
        }
        const dt = this.factory.namedNode(datatypeIRI);
        return this.factory.literal(t.value, dt);
    }

        // Parse the IRI that appears after ^^ in a typed literal.
    // Supports:
    //   "..."^^<http://...>
    //   "..."^^xsd:Date
    //   "..."^^:Local
    parseDatatypeIri() {
        const t = this.current();

        // <absolute-or-relative>
        if (t.type === 'IRIREF') {
            this.consume('IRIREF');
            return this.resolveIRI(t.value);
        }

        // prefixed name: ex:Foo
        if (t.type === 'IDENT' && this.lookahead().type === 'COLON') {
            const prefixTok = this.consume('IDENT');   // ex
            this.consume('COLON');                     // :

            const prefixName = prefixTok.value;
            const base = this.prefixes[prefixName];
            if (!base) {
                throw new Notation3ParsingError(`Unknown prefix "${prefixName}"`, t.line, t.col);
            }

            let local = '';
            if (this.match('IDENT')) {
                local = this.consume('IDENT').value;
            }

            return base + local;
        }

        // default prefix: :Foo
        if (t.type === 'COLON') {
            this.consume('COLON');

            if (!this.match('IDENT')) {
                const tt = this.current();
                throw new Notation3ParsingError(
                    `Expected local name after ':' in datatype IRI`, tt.line, tt.col
                );
            }

            const local = this.consume('IDENT').value;
            const base = this.prefixes[''];
            if (!base) {
                throw new Notation3ParsingError('Default prefix ":" is not defined for datatype IRI');
            }

            return base + local;
        }

        throw new Notation3ParsingError(
            `Expected IRI or prefixed name after "^^"`, t.line, t.col
        );
    }

    
    // ---- Helpers ------------------------------------------------------------
    
    genBlankNodeId() {
        this.blankNodeCounter += 1;
        return `b${runConstantId}_${this.blankNodeCounter}`;
    }

    // For unlabeled blank nodes ([], [ ... ], lists if you ever need bnodes there)
    createBlankNode() {
        const id = this.genBlankNodeId();
        const bn = this.factory.blankNode(id);
        this.registerBlankNode(bn);
        return bn;
    }

    // For "_:label" blank nodes; scope is the current graph (doc or formula)
    createLabeledBlankNode(label) {
        const env = this.bnodeLabelEnvStack[this.bnodeLabelEnvStack.length - 1];

        let bn = env.get(label);
        if (!bn) {
            const id = this.genBlankNodeId();
            bn = this.factory.blankNode(id);
            env.set(label, bn);
            this.registerBlankNode(bn);
        }
        return bn;
    }

    // Register a blank node as existential in the *current* graph:
    // - if in a formula: formula's E
    // - otherwise: document's E
    registerBlankNode(bn) {
        if (this.formulaContextStack.length > 0) {
            const ctx = this.formulaContextStack[this.formulaContextStack.length - 1];
            ctx.existentials.add(bn);
        } else {
            this.docExistentials.add(bn);
        }
    }
    
    resolveIRI(iriRefValue) {
        // iriRefValue is the inside of <...>, so could be absolute or relative
        if (this.baseIRI && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(iriRefValue)) {
            // Relative – resolve against base
            try {
                return new URL(iriRefValue, this.baseIRI).href;
            } catch {
                // Fallback: just concatenate (very minimal)
                return this.baseIRI + iriRefValue;
            }
        }
        return iriRefValue;
    }

    // Register a universal variable (?x, ?y, ...) for the *document* graph.
    // Universals in N3 are implicitly quantified at the document level,
    // even if they first appear only inside a graph term. :contentReference[oaicite:2]{index=2}
    registerVariable(v) {
        const name = v.value;
        if (!this.docUniversals.has(name)) {
            this.docUniversals.set(name, v);
        }
    }
}

// ---- Public API -----------------------------------------------------------

export function parseN3(source, options = {}) {
    const tokens = tokenize(source);
    const parser = new Parser(tokens, options);
    try {
        return parser.parseDocument();
    } catch (e) {
        let message = e.message;
        if (e.line) {
            message += `\n\n${getLinesNtoM(source, e.line, e.line+3, e.col)}\n`
        }
        e.message = message 
        throw e
    }
}

class Notation3ParsingError extends Error {
  constructor(message, line, col) {
    if (line != null && col != null) {
      message = `${message} at ${line}:${col}`;
    }
    super(message);
    this.name = new.target.name;
    this.line = line;
    this.col = col;
  }
}

function getLinesNtoM(str, n, m, col) {
    n -= 1
    if (m <= n) return "";
    const lines = str.split('\n');      // turn into array of lines
    const slice = lines.slice(n, m); // N, N+1, N+2  (3 lines)
    const errorLines = slice
    .map((line, i) => `${(n + i + 1).toString().padEnd(3)} |\t${line}`) // use n as the first number
    .join('\n');
    const offendingLine = lines.slice(n, n+1)[0]
    return `${errorLines}}`;
}