// n3-engine.js
//
// Very small forward-chaining engine for N3-style rules:
//
//   { body } log:implies { head } .
//
// Works over the Document / Formula AST your parser produces.

// You probably already have these in your parser module.
// Duplicated here for clarity; feel free to import instead.

import { isBuiltinIRI, evaluateBuiltin } from './builtins.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const LOG = 'http://www.w3.org/2000/10/swap/log#';

const LOG_IMPLIES = LOG + 'implies';
const LOG_IMPLIEDBY = LOG + 'impliedBy'

const XSD = 'http://www.w3.org/2001/XMLSchema#';


/**
* Structural equality on terms (except we ignore Formula equality for now).
*/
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
        
        // For this engine we never really compare Formulas/Documents as terms.
        // If we do encounter them, we fall back on reference equality.
        case 'Formula':
        case 'Document':
        return false;
        
        default:
        return false;
    }
}

/**
* Triple equality via termEquals.
*/
function tripleEquals(a, b) {
    return (
        termEquals(a.subject, b.subject) &&
        termEquals(a.predicate, b.predicate) &&
        termEquals(a.object, b.object)
    );
}

/**
* N3 Engine
*
* options:
*  - maxIterations: safety bound for saturation loop (default: Infinity)
*  - debug: boolean, log intermediate steps to console (default: false)
*/
export class Engine {
    constructor(options = {}) {
        const defaults = {
            maxIterations: Infinity,
            debug: false,
        };
        this.options = { ...defaults, ...options };
        
        this._bnodeCounter = 0;
    }
    
    // Public API --------------------------------------------------------------
    
    /**
    * Run forward-chaining on one or more Document ASTs.
    *
    * @param {Object|Object[]} documents - Document term(s) from the parser.
    * @returns {{
    *   documents: Object[],
    *   facts: Object[],
    *   rules: Object[],
    *   inferred: Object[],
    *   iterations: number
    * }}
    */
    run(documents) {
        const docs = Array.isArray(documents) ? documents : [documents];
        
        const { facts, rules } = this._collectKB(docs);
        
        if (this.options.debug) {
            console.log(`Engine: collected ${facts.length} facts, ${rules.length} rules`);
        }
        
        const inferred = [];
        let iterations = 0;
        
        let changed = true;
        while (changed && iterations < this.options.maxIterations) {
            iterations += 1;
            changed = false;
            
            for (const ruleTriple of rules) {
                const antecedent = ruleTriple.subject; // Formula
                const consequent = ruleTriple.object;  // Formula
                
                const matches = this._matchRule(antecedent, facts);
                
                if (this.options.debug && matches.length > 0) {
                    console.log(
                        `Iteration ${iterations}: rule fired ${matches.length} times`,
                        ruleTriple
                    );
                }
                
                for (const bindings of matches) {
                    const newTriples = this._instantiateConsequent(consequent, bindings);
                    for (const t of newTriples) {
                        if (!this._tripleExists(facts, t)) {
                            facts.push(t);
                            inferred.push(t);
                            changed = true;
                            
                            if (this.options.debug) {
                                console.log('  + inferred triple', this._prettyTriple(t));
                            }
                            
                            // NEW: if the inferred triple is itself a rule (F log:implies G),
                            // add it to the rule set so it can fire in subsequent iterations.
                            if (this._isRuleTriple(t) && !this._tripleExists(rules, t)) {
                                rules.push(t);
                                
                                if (this.options.debug) {
                                    console.log('  + new rule', this._prettyTriple(t));
                                }
                            }
                        }
                    }
                    
                }
            }
        }
        
        if (this.options.debug) {
            console.log(`Engine finished in ${iterations} iteration(s)`);
            console.log(`Total facts (incl. original): ${facts.length}`);
            console.log(`Newly inferred: ${inferred.length}`);
        }
        
        // NOTE: we do *not* mutate the original Document.triples here.
        // facts/rules contain references to the originals plus new inferred triples.
        // You can merge them back into a Document if you want.
        return {
            documents: docs,
            facts,
            rules,
            inferred,
            iterations,
        };
    }
    
    // Internal helpers --------------------------------------------------------
    
    /**
    * Partition triples into facts and rules for a set of Documents.
    */
    _collectKB(documents) {
        const facts = [];
        const rules = [];
        
        for (const doc of documents) {
            if (!doc || doc.termType !== 'Document') {
                throw new Error('Engine.run expects Document term(s) from the parser');
            }
            
            for (const t of doc.triples || []) {
                if (this._isRuleTriple(t)) {
                    rules.push(t);
                } else {
                    facts.push(t);
                }
            }
        }
        
        return { facts, rules };
    }
    
    /**
    * A rule triple is:
    *   { <Formula> log:implies <Formula> } .
    */
    _isRuleTriple(triple) {
        return (
            triple &&
            triple.predicate &&
            triple.predicate.termType === 'NamedNode' &&
            (triple.predicate.value === LOG_IMPLIES || triple.predicate.value === LOG_IMPLIEDBY) &&
            triple.subject &&
            triple.subject.termType === 'Formula' &&
            triple.object &&
            triple.object.termType === 'Formula'
        );
    }
    
    /**
    * Find all variable bindings for which `antecedentFormula.triples`
    * (a conjunction of patterns) matches the known facts.
    *
    * @returns {Array<Object>} array of bindings { varName -> term }
    */
    _matchRule(antecedentFormula, facts) {
        const patterns = antecedentFormula.triples || [];
        const results = [];
        
        const backtrack = (index, bindings) => {
            if (index === patterns.length) {
                results.push(bindings);
                return;
            }
            
            const pattern = patterns[index];
            
            const predIRI = pattern.predicate &&
            pattern.predicate.termType === 'NamedNode'
            ? pattern.predicate.value
            : null;
            
            if (predIRI && isBuiltinIRI(predIRI)) {
                // Builtin triple: ask builtins module for matching bindings.
                const newBindingsList = evaluateBuiltin(pattern, bindings);
                for (const nb of newBindingsList) {
                    backtrack(index + 1, nb);
                }
                return;
            }
            
            // Normal triple: match against facts (your existing code)
            for (const fact of facts) {
                const newBindings = this._unifyTriple(pattern, fact, bindings);
                if (newBindings) {
                    backtrack(index + 1, newBindings);
                }
            }
        };
        
        backtrack(0, {});
        return results;
    }
    
    /**
    * Unify a pattern triple with a fact triple under current bindings.
    */
    _unifyTriple(pattern, fact, bindings) {
        let b = bindings;
        
        b = this._unifyTerm(pattern.subject, fact.subject, b);
        if (!b) return null;
        
        b = this._unifyTerm(pattern.predicate, fact.predicate, b);
        if (!b) return null;
        
        b = this._unifyTerm(pattern.object, fact.object, b);
        if (!b) return null;
        
        return b;
    }
    
    /**
    * Unify a pattern term with a fact term.
    * - Variables (?) can bind to any term
    * - Non-variables must be equal
    */
    _unifyTerm(patternTerm, factTerm, bindings) {
        if (!patternTerm || !factTerm) return null;
        
        if (patternTerm.termType === 'Variable') {
            const name = patternTerm.value;
            const existing = bindings[name];
            
            if (!existing) {
                // New binding
                return { ...bindings, [name]: factTerm };
            } else {
                // Existing binding must be consistent
                return termEquals(existing, factTerm) ? bindings : null;
            }
        }
        
        // Non-variable must match exactly
        return termEquals(patternTerm, factTerm) ? bindings : null;
    }
    
    /**
    * Instantiate the consequent formula under the given bindings.
    * - Variables are replaced by their bound terms
    * - BlankNodes in the head become fresh blank nodes per rule application
    */
    _instantiateConsequent(consequentFormula, bindings) {
        const triples = consequentFormula.triples || [];
        const bnodeMap = new Map(); // original bnode label -> fresh bnode term
        
        const subst = (term) => this._substituteTerm(term, bindings, bnodeMap);
        
        return triples.map((t) => ({
            subject: subst(t.subject),
            predicate: subst(t.predicate),
            object: subst(t.object),
        }));
    }
    
    _substituteTerm(term, bindings, bnodeMap) {
        if (!term) return term;
        
        switch (term.termType) {
            case 'Variable': {
                const bound = bindings[term.value];
                // In well-formed N3 rules, all head vars occur in the body.
                // If not bound, we just leave it as-is (non-ground conclusion).
                return bound || term;
            }
            
            case 'BlankNode': {
                let mapped = bnodeMap.get(term.value);
                if (!mapped) {
                    mapped = {
                        termType: 'BlankNode',
                        value: this._newBlankNodeId(),
                    };
                    bnodeMap.set(term.value, mapped);
                }
                return mapped;
            }
            
            // NamedNode / Literal / Formula / Document: identity
            default:
            return term;
        }
    }
    
    _newBlankNodeId() {
        const id = `engine_b${this._bnodeCounter++}`;
        return id;
    }
    
    _tripleExists(list, triple) {
        return list.some((t) => tripleEquals(t, triple));
    }
    
    _pretty(term, indent = 0) {
        if(term.termType === "Formula" || term.termType === "Document") {
            return this._prettyTerm(term, indent)
        } else if (term.subject && term.predicate && term.object) {
            return this._prettyTriple(term, indent)
        } else {
            throw new Error(`Pretty printing is not supported for terms of type ${term.termType}.`)
        }
    }
    _prettyTerm(term, indent = 0) {
        if (!term) return '⟂';
        
        switch (term.termType) {
            case 'NamedNode':
            return `<${term.value}>`;
            
            case 'BlankNode':
            return `_:${term.value}`;
            
            case 'Variable':
            return `?${term.value}`;
            
            case 'Literal':
            return this._prettyLiteral(term);
            
            case 'Formula': {
                const pad = ' '.repeat(indent);
                const innerPad = ' '.repeat(indent + 2);
                const lines = [];
                
                lines.push(pad + '{');
                
                for (const triple of term.triples || []) {
                    const s = this._prettyTerm(triple.subject, indent + 2);
                    const p = this._prettyTerm(triple.predicate, indent + 2);
                    const o = this._prettyTerm(triple.object, indent + 2);
                    
                    lines.push(`${innerPad}${s} ${p} ${o} .`);
                }
                
                lines.push(pad + '}');
                
                return lines.join('\n');
            }
            
            default:
            return `[${term.termType}]`;
        }
    }
    
    _prettyTriple(triple, indent = 0) {
        const pad = ' '.repeat(indent);
        
        const s = this._prettyTerm(triple.subject, indent);
        const p = this._prettyTerm(triple.predicate, indent);
        
        // If the object is a Formula, do NOT add extra indentation:
        // we want:
        //   { ... } <implies> {
        //     ...
        //   }
        // not:
        //   { ... } <implies>   {
        //       ...
        //     }
        const extraIndentForObject =
        triple.object && triple.object.termType === 'Formula' ? 0 : 2;
        
        const o = this._prettyTerm(triple.object, indent + extraIndentForObject);
        
        return `${pad}${s} ${p} ${o}`;
    }
    _prettyLiteral(lit) {
        const dt = lit.datatype && lit.datatype.value;
        const lang = lit.language || '';
        const lex = lit.value;
        
        // Language-tagged
        if (lang) {
            return `"${this._escapeString(lex)}"@${lang}`;
        }
        
        // Untyped or xsd:string
        if (!dt || dt === XSD + 'string') {
            return `"${this._escapeString(lex)}"`;
        }
        
        // xsd:boolean: print bare true/false
        if (dt === XSD + 'boolean') {
            // Normalise common lexical forms
            const v = lex === '1' ? 'true' : lex === '0' ? 'false' : lex;
            return v;
        }
        
        // Numeric types: print bare
        if (
            dt === XSD + 'integer' ||
            dt === XSD + 'decimal' ||
            dt === XSD + 'double'
        ) {
            return lex;
        }
        
        // Other typed literals: "lex"^^<datatype>
        return `"${this._escapeString(lex)}"^^<${dt}>`;
    }
    
    _escapeString(s) {
        return s
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t');
    }
    
}
