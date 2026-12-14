import { inspectSteps } from './step-checker.js';
import { inspectColumn } from './column-checker.js';

self.addEventListener('message', ({ data }) => {
  const { id, exercises } = data;
  self.postMessage({ id, results: exercises.map(block => block.type === 'math'
    ? inspectSteps(block.steps) : [inspectColumn(block)]) });
});
