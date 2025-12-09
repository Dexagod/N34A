"use strict";

/**
 * Tokenizer
 * ---------
 * Turns N3 text into a stream of tokens.
 */
class Tokenizer {
  constructor(input) {
    this.input = input;
    this.len = input.length;
    this.pos = 0;
    this.line = 1;
    this.col = 1;
    this.current = null;
  }

  eof() {
    return this.pos >= this.len;
  }

  peekChar(offset = 0) {
    const p = this.pos + offset;
    return p < this.len ? this.input[p] : null;
  }

  advance() {
    if (this.eof()) return null;
    const ch = this.input[this.pos++];
    if (ch === "\n") {
      this.line++;
      this.col = 1;
    } else {
      this.col++;
    }
    return ch;
  }

  error(msg) {
    throw new SyntaxError(`${msg} at line ${this.line}, column ${this.col}`);
  }

  skipWhitespaceAndComments() {
    while (!this.eof()) {
      const ch = this.peekChar();
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        this.advance();
        continue;
      }
      if (ch === "#") {
        // Comment until end of line
        while (!this.eof() && this.peekChar() !== "\n") {
          this.advance();
        }
        continue;
      }
      break;
    }
  }

  readWhile(predicate) {
    let result = "";
    while (!this.eof() && predicate(this.peekChar())) {
      result += this.advance();
    }
    return result;
  }

  readIRI() {
    // assumes current char is '<'
    const startLine = this.line;
    const startCol = this.col;
    this.advance(); // consume '<'
    let iri = "";
    while (!this.eof()) {
      const ch = this.peekChar();
      if (ch === ">") {
        this.advance(); // consume '>'
        return {
          type: "IRI",
          value: iri,
          line: startLine,
          col: startCol
        };
      }
      // TODO: handle escape sequences if needed
      iri += this.advance();
    }
    this.error("Unterminated IRI");
  }

  readString() {
    const quote = this.peekChar();
    const startLine = this.line;
    const startCol = this.col;
    this.advance(); // consume quote
    let value = "";
    while (!this.eof()) {
      const ch = this.advance();
      if (ch === quote) {
        return {
          type: "STRING",
          value,
          line: startLine,
          col: startCol
        };
      }
      if (ch === "\\") {
        // Simple escape handling
        const esc = this.advance();
        switch (esc) {
          case "n":
            value += "\n";
            break;
          case "t":
            value += "\t";
            break;
          case "r":
            value += "\r";
            break;
          case "\\":
            value += "\\";
            break;
          case '"':
            value += '"';
            break;
          case "'":
            value += "'";
            break;
          default:
            // Keep unknown escapes literally
            value += esc;
            break;
        }
      } else {
        value += ch;
      }
    }
    this.error("Unterminated string literal");
  }

  readNumberOrIdentifierStartingWithDash() {
    // called when current char is '-'
    const next = this.peekChar(1);
    if (next && /[0-9]/.test(next)) {
      return this.readNumber();
    }
    // fall back to IDENT: "-" and following name chars
    const startLine = this.line;
    const startCol = this.col;
    const name = this.readWhile(ch => /[A-Za-z0-9_\-]/.test(ch));
    return {
      type: "IDENT",
      value: name,
      line: startLine,
      col: startCol
    };
  }

  readNumber() {
    const startLine = this.line;
    const startCol = this.col;
    const numStr = this.readWhile(ch => /[0-9+\-eE.]/.test(ch));
    const num = Number(numStr);
    if (Number.isNaN(num)) {
      this.error(`Invalid number literal '${numStr}'`);
    }
    return {
      type: "NUMBER",
      value: num,
      raw: numStr,
      line: startLine,
      col: startCol
    };
  }

  readAtName() {
    // '@prefix', '@base', '@en', '@en-gb', ...
    const startLine = this.line;
    const startCol = this.col;
    this.advance(); // consume '@'
    const name = this.readWhile(ch => /[A-Za-z0-9\-]/.test(ch));
    if (!name) {
      this.error("Expected name after '@'");
    }
    return {
      type: "AT_NAME",
      value: name,
      line: startLine,
      col: startCol
    };
  }

  readPNLocal() {
    return this.readWhile(ch => /[A-Za-z0-9_.\-]/.test(ch));
  }

  readIdentifierOrPrefixedName() {
    const startLine = this.line;
    const startCol = this.col;
    const head = this.readWhile(ch => /[A-Za-z0-9_\-]/.test(ch));
    if (this.peekChar() === ":") {
      this.advance(); // consume ':'
      const local = this.readPNLocal();
      return {
        type: "PNAME",
        value: head + ":" + local,
        line: startLine,
        col: startCol
      };
    }
    return {
      type: "IDENT",
      value: head,
      line: startLine,
      col: startCol
    };
  }

  readDefaultPrefixedNameOrColon() {
    const startLine = this.line;
    const startCol = this.col;
    // current char is ':'
    const next = this.peekChar(1);
    if (next && /[A-Za-z_]/.test(next)) {
      this.advance(); // consume ':'
      const local = this.readPNLocal();
      return {
        type: "PNAME",
        value: ":" + local,
        line: startLine,
        col: startCol
      };
    }
    this.advance(); // just colon
    return {
      type: "PUNCT",
      value: ":",
      line: startLine,
      col: startCol
    };
  }

  readNextToken() {
    this.skipWhitespaceAndComments();
    if (this.eof()) {
      return {
        type: "EOF",
        value: null,
        line: this.line,
        col: this.col
      };
    }

    const ch = this.peekChar();

    // IRI
    if (ch === "<") {
      return this.readIRI();
    }

    // String literal
    if (ch === '"' || ch === "'") {
      return this.readString();
    }

    // '@' names
    if (ch === "@") {
      return this.readAtName();
    }

    // Default prefix or colon
    if (ch === ":") {
      return this.readDefaultPrefixedNameOrColon();
    }

    // Numbers / '-' starting number
    if (ch === "-" || /[0-9]/.test(ch)) {
      if (ch === "-") {
        return this.readNumberOrIdentifierStartingWithDash();
      }
      return this.readNumber();
    }

    // Two-char tokens
    if (ch === "^" && this.peekChar(1) === "^") {
      const startLine = this.line;
      const startCol = this.col;
      this.advance();
      this.advance();
      return {
        type: "HAT_HAT",
        value: "^^",
        line: startLine,
        col: startCol
      };
    }

    if (ch === "=" && this.peekChar(1) === ">") {
      const startLine = this.line;
      const startCol = this.col;
      this.advance();
      this.advance();
      return {
        type: "IMPLIES",
        value: "=>",
        line: startLine,
        col: startCol
      };
    }

    // Punctuation
    const punctSet = ".;,()[]{}";
    if (punctSet.includes(ch)) {
      const startLine = this.line;
      const startCol = this.col;
      this.advance();
      return {
        type: "PUNCT",
        value: ch,
        line: startLine,
        col: startCol
      };
    }

    // Identifier / prefixed name starting with letter or '_'
    if (/[A-Za-z_]/.test(ch)) {
      return this.readIdentifierOrPrefixedName();
    }

    // Anything else is an error for now
    this.error(`Unexpected character '${ch}'`);
  }

  peek() {
    if (!this.current) {
      this.current = this.readNextToken();
    }
    return this.current;
  }

  consume(expectedType = null, expectedValue = null) {
    const tok = this.peek();
    if (expectedType && tok.type !== expectedType) {
      this.error(`Expected token type ${expectedType}, got ${tok.type}`);
    }
    if (expectedValue !== null && tok.value !== expectedValue) {
      this.error(
        `Expected token value '${expectedValue}', got '${tok.value}'`
      );
    }
    this.current = null;
    return tok;
  }

  match(type, value = null) {
    const tok = this.peek();
    if (tok.type !== type) return false;
    if (value !== null && tok.value !== value) return false;
    return true;
  }
}

/**
 * Parser
 * ------
 * Recursive descent parser for a useful subset of N3/Turtle.
 */
class Parser {
  constructor(tokenizer) {
    this.tok = tokenizer;
    this.prefixes = Object.create(null); // prefix -> IRI string
    this.base = null;
    this.statements = [];
    this.blankNodeCounter = 0;
  }

  parseDocument() {
    while (!this.tok.match("EOF")) {
      if (this.tok.match("AT_NAME")) {
        const at = this.tok.peek().value;
        if (at === "prefix" || at === "base") {
          this.parseAtDirective();
          continue;
        }
      }
      if (this.tok.match("IDENT")) {
        const kw = this.tok.peek().value;
        if (kw === "PREFIX" || kw === "BASE") {
          this.parseSparqlDirective();
          continue;
        }
      }
      // Otherwise, statement = triples '.'
      this.parseTriples();
      this.tok.consume("PUNCT", ".");
    }

    return {
      type: "Document",
      base: this.base,
      prefixes: { ...this.prefixes },
      statements: this.statements
    };
  }

  parseAtDirective() {
    const token = this.tok.consume("AT_NAME");
    if (token.value === "prefix") {
      // @prefix ex: <http://example.org/> .
      const nameTok = this.tok.consume("PNAME");
      const iriTok = this.tok.consume("IRI");
      this.tok.consume("PUNCT", ".");
      const qname = nameTok.value; // e.g. "ex:" or ":"
      const idx = qname.indexOf(":");
      const prefix = qname.slice(0, idx); // may be ""
      this.prefixes[prefix] = iriTok.value;
    } else if (token.value === "base") {
      // @base <http://example.org/> .
      const iriTok = this.tok.consume("IRI");
      this.tok.consume("PUNCT", ".");
      this.base = iriTok.value;
    } else {
      this.error(`Unknown @ directive '@${token.value}'`);
    }
  }

  parseSparqlDirective() {
    const kw = this.tok.consume("IDENT").value; // PREFIX or BASE
    if (kw === "PREFIX") {
      const nameTok = this.tok.consume("PNAME"); // ex:
      const iriTok = this.tok.consume("IRI");
      this.tok.consume("PUNCT", ".");
      const qname = nameTok.value;
      const idx = qname.indexOf(":");
      const prefix = qname.slice(0, idx);
      this.prefixes[prefix] = iriTok.value;
    } else if (kw === "BASE") {
      const iriTok = this.tok.consume("IRI");
      this.tok.consume("PUNCT", ".");
      this.base = iriTok.value;
    } else {
      this.error(`Unknown directive '${kw}'`);
    }
  }

  newBlankNode() {
    this.blankNodeCounter++;
    return {
      termType: "BlankNode",
      value: "b" + this.blankNodeCounter
    };
  }

  namedNode(iri) {
    return {
      termType: "NamedNode",
      value: iri
    };
  }

  literal(value, datatypeIRI, language = "") {
    return {
      termType: "Literal",
      value: String(value),
      language,
      datatype: this.namedNode(datatypeIRI)
    };
  }

  collection(items) {
    return {
      termType: "Collection",
      items
    };
  }

  addTriple(subject, predicate, object) {
    this.statements.push({
      type: "Triple",
      subject,
      predicate,
      object
    });
  }

  expandPrefixedName(qname) {
    const idx = qname.indexOf(":");
    const prefix = qname.slice(0, idx);
    const local = qname.slice(idx + 1);
    const baseIRI = this.prefixes[prefix];
    if (!baseIRI) {
      throw new Error(`Unknown prefix '${prefix}' in '${qname}'`);
    }
    return baseIRI + local;
  }

  parseTriples() {
    const subject = this.parseGraphNode();
    this.parsePropertyListNotEmpty(subject);
  }

  parseGraphNode() {
    if (this.tok.match("PUNCT", "[")) {
      return this.parseBlankNodePropertyList();
    }
    if (this.tok.match("PUNCT", "(")) {
      return this.parseCollection();
    }
    return this.parseTerm();
  }

  parseBlankNodePropertyList() {
    this.tok.consume("PUNCT", "[");
    const bnode = this.newBlankNode();
    if (!this.tok.match("PUNCT", "]")) {
      this.parsePropertyListNotEmpty(bnode);
    }
    this.tok.consume("PUNCT", "]");
    return bnode;
  }

  parseCollection() {
    this.tok.consume("PUNCT", "(");
    const items = [];
    while (!this.tok.match("PUNCT", ")")) {
      const item = this.parseObject();
      items.push(item);
    }
    this.tok.consume("PUNCT", ")");
    return this.collection(items);
  }

  parsePropertyListNotEmpty(subject) {
    while (true) {
      const predicate = this.parseVerb();
      // object list
      const firstObj = this.parseObject();
      this.addTriple(subject, predicate, firstObj);
      while (this.tok.match("PUNCT", ",")) {
        this.tok.consume("PUNCT", ",");
        const obj = this.parseObject();
        this.addTriple(subject, predicate, obj);
      }

      if (!this.tok.match("PUNCT", ";")) {
        break;
      }
      // consume ';' and maybe continue with another predicate
      this.tok.consume("PUNCT", ";");
      if (this.tok.match("PUNCT", ".") || this.tok.match("EOF")) {
        break;
      }
    }
  }

  parseVerb() {
    // 'a' | IRI | prefixed name
    if (this.tok.match("IDENT") && this.tok.peek().value === "a") {
      this.tok.consume("IDENT", "a");
      return this.namedNode(
        "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"
      );
    }
    return this.parseTerm();
  }

  parseObject() {
    return this.parseGraphNode();
  }

  parseTerm() {
    const tok = this.tok.peek();
    switch (tok.type) {
      case "IRI": {
        this.tok.consume("IRI");
        return this.namedNode(tok.value);
      }
      case "PNAME": {
        this.tok.consume("PNAME");
        const iri = this.expandPrefixedName(tok.value);
        return this.namedNode(iri);
      }
      case "STRING":
        return this.parseStringLiteral();
      case "NUMBER": {
        this.tok.consume("NUMBER");
        // For now, always xsd:double
        const XSD_DOUBLE = "http://www.w3.org/2001/XMLSchema#double";
        return this.literal(tok.value, XSD_DOUBLE);
      }
      case "IDENT": {
        if (tok.value === "true" || tok.value === "false") {
          this.tok.consume("IDENT");
          const XSD_BOOLEAN = "http://www.w3.org/2001/XMLSchema#boolean";
          return this.literal(tok.value, XSD_BOOLEAN);
        }
        // Otherwise treat as bare IRI? For N3 you'd usually not have this.
        // We could throw instead, but this keeps it permissive:
        this.tok.consume("IDENT");
        return this.namedNode(tok.value);
      }
      default:
        this.tok.error(`Unexpected token '${tok.type}' as term`);
    }
  }

  parseStringLiteral() {
    const tok = this.tok.consume("STRING");
    let language = "";
    let datatypeIRI =
      "http://www.w3.org/2001/XMLSchema#string";

    // Optional language tag or datatype
    if (this.tok.match("AT_NAME")) {
      // language tag: @en, @en-gb
      const langTok = this.tok.consume("AT_NAME");
      language = langTok.value;
      datatypeIRI =
        "http://www.w3.org/1999/02/22-rdf-syntax-ns#langString";
    } else if (this.tok.match("HAT_HAT")) {
      // datatype: ^^ <iri> or ^^ ex:foo
      this.tok.consume("HAT_HAT");
      let dt;
      if (this.tok.match("IRI")) {
        dt = this.tok.consume("IRI").value;
      } else if (this.tok.match("PNAME")) {
        const qname = this.tok.consume("PNAME").value;
        dt = this.expandPrefixedName(qname);
      } else {
        this.tok.error(
          "Expected IRI or prefixed name after '^^'"
        );
      }
      datatypeIRI = dt;
    }

    return this.literal(tok.value, datatypeIRI, language);
  }
}

/**
 * Public API
 * ----------
 * parseN3Input(input: string) -> AST
 */
function parseN3(input) {
  const tokenizer = new Tokenizer(input);
  const parser = new Parser(tokenizer);
  return parser.parseDocument();
}

// If you want to use it in a browser without modules:
// window.parseN3Input = parseN3Input;

module.exports = { parseN3 };
