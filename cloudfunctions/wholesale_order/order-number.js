function orderNumberValues(value) {
  const text = String(value);
  // A numeric alias is only valid when its exact decimal spelling survives conversion.
  const numeric = Number(text);
  return /^(0|[1-9]\d*)$/.test(text) && Number.isSafeInteger(numeric) ? [text, numeric] : [text];
}

module.exports = { orderNumberValues };
