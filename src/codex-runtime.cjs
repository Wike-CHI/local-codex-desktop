'use strict';
// A path hash alone cannot bind the file subsequently opened by spawn. Until
// that race is addressed, only the SDK's default CLI selection is available.
function compatibleCodexPath() { return null; }
module.exports = { compatibleCodexPath };
