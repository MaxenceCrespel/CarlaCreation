// Bon en euros (concours, cadeau) : code à usage unique créé dans l'admin,
// utilisable par n'importe qui (contrairement aux codes personnels, liés à un compte).
export const isVoucher = (p) => Boolean(p.single_use) && p.client_id == null;
