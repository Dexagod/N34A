import { parseN3 } from './parser.js';

const n3 = `
    @base <http://example.org/> .
    @prefix : <#> .
    @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>.
    
    :a :b :c.
    :x :y (:a :b :c).

    :test a :Test.
    :test a :Test, :Test2.

    :test a :Test; rdf:description "A test".

    :test :is [ rdf:type :BlankNodeTest; rdf:description "A blank node" ] .

    # {:a :b ?x} => { ?x :d :e }.
    # ends

`;

const { quads, baseIRI } = parseN3(n3);

console.log(baseIRI); // 'http://example.org/'
console.log(JSON.stringify(quads, null, 2));



// const { quads, baseIRI } = parseN3Old(n3);

// console.log(baseIRI); // 'http://example.org/'
// console.log(quads);
/*
[
  { subject: NamedNode('http://example.org/s'),
    predicate: NamedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'),
    object: NamedNode('http://example.org/C'),
    graph: DefaultGraph },

  { subject: NamedNode('http://example.org/s'),
    predicate: NamedNode('http://example.org/p'),
    object: Literal("hello", "en"),
    graph: DefaultGraph },

  { subject: NamedNode('http://example.org/s'),
    predicate: NamedNode('http://example.org/p'),
    object: Literal("42", xsd:integer),
    graph: DefaultGraph },

  { subject: NamedNode('http://example.org/s'),
    predicate: NamedNode('http://example.org/p'),
    object: Literal("true", xsd:boolean),
    graph: DefaultGraph },
]
*/
