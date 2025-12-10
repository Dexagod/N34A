import { parseN3 } from './parser.js';
import { Engine } from './engine.js';


const n3Source = `
@prefix : <https://example.org/ns#>.
@prefix xsd: <http://www.w3.org/2001/XMLSchema#>.
@prefix math: <http://www.w3.org/2000/10/swap/math#>.
@prefix list: <http://www.w3.org/2000/10/swap/list#>.
@prefix log: <http://www.w3.org/2000/10/swap/log#>.

:Alice :age 15 .
:Bob :country :Germany.

:Bob :age 19 .
:Bob :country :France.

:Carol :age 25 .
:Carol :country :China.

:Ruben :age 18 .
:Ruben :country :Belgium.

:Germany :in :Europe.
:Belgium :in :Europe.
:France :in :Europe.
:China :in :Asia.



{ 
  ?Person :age ?age.
  ?age math:notLessThan 18.
  ?Person :country ?Country.
  ?Country :in :Europe.
} => {
  ?Person a :Adult.
  ?Person a :European.
} .
`;

const doc = parseN3(n3Source);      // -> the Document structure you pasted
console.log('DOC', JSON.stringify(doc, null, 2))
const engine = new Engine({ debug: true });

const result = engine.run(doc);

console.log('Derived results:');
console.log('')
for (const t of result.inferred) {
  console.log(engine._pretty(t));
}
console.log('')