/**
 * Built-in key pair of the QR License Number Generator product (RSA-3072, OAEP SHA-256).
 * The Problem Editor wraps each package content key for the public key in the
 * .pau header (header.escrow), so any QR License Number Generator can import a
 * .pau without linking. The private key is only in the generator.
 */
export const PRODUCT_ESCROW_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAu63gBppAFchn9jmT4l10\n2TWtSgR+n+lYuhGQjZ+8l0CmH0ohHtDubY2CqI5ey1DJBy1izIuV4+v9m7vE/bHz\noM321e2Ua+lj63rtbz9zhYii9NT6vr5Op1SUYS4CfDI4SLqifNvYOIRZWqFEo2Ot\nC+rG05rpX7epaO0CG/MF8XCEjLT+QFdD8//HNDmPenfOdsUmeJpU5ELyPC02ANz9\nCgvSPn6j40Iu7YG+3ZQGtLNcDNEmYv93eWR+ps+PJn3QX82bKACgrcpmWHsloajM\n9YjxxkQfMsr8qnoemieaH8Y2ht4nLszkdQgr15GMk/F5rietmSHCBXEz7CtV8moR\nxmv2n0SvatayJMAQAd5aYPSTN5j6SaPlpRwkBlkmKMk6FUw1x/0px55lkllIkEHf\nTft+D4kVIgIsMzpEuI2J7MwbKmU9kBcyTkzukxEAbR9D1Px7owGP4MQhG9LYwHS4\nFFsz38v7nNbLmofxZbfhXtiaQ1RtvFiU3qk4Gmlgh6BRAgMBAAE=\n-----END PUBLIC KEY-----\n";
export const PRODUCT_ESCROW_FINGERPRINT = "dc999c80d30ee3ff4e63ca83fa76064736569413d949b9cbef90ee13b91f7c8e";
