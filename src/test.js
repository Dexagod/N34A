import { parseN3 } from './parser.js';
import { Engine } from './engine.js';

const n3Source = `
@prefix log: <http://www.w3.org/2000/10/swap/log#>.
@prefix : <https://eyereasoner.github.io/ns#>.

:Minka a :Cat.
:Charly a :Dog.

{
    ?x a :Cat.
} => {
    {
        ?y a :Dog.
    } => {
        :test :is true.
    }.
}.
`;

const doc = parseN3(n3Source);      // -> the Document structure you pasted
const engine = new Engine({ debug: true });

const result = engine.run(doc);

console.log('Derived results:');
console.log('')
for (const t of result.inferred) {
  console.log(engine._pretty(t));
}
console.log('')