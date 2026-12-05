// Runs inside the Hi3D page itself. Hi3D downloads some models from a temporary in-page link that it
// throws away right after the click; keep those links alive for two minutes so the helper can read the file.
(() => {
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = (u) => { setTimeout(() => revoke(u), 120000); };
})();
