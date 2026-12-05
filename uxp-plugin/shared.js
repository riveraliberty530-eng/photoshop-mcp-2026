function checkBatch(results) {
  const error = results.find(x => x && (x._obj === 'error' || (typeof x.result === 'number' && x.result < 0)));
  if (error) throw new Error(error.message || ('Photoshop error ' + error.result));
  return results;
}
module.exports = { checkBatch };
