# SAML sign-in

CATS acts as a SAML 2.0 service provider. People start at the CATS sign-in page, go to your identity provider, and come back signed in. Their CATS account must already exist (same email); SAML does not create accounts, and roles still come from CATS.

## Set up
1. Set `PUBLIC_URL` to the address people use for CATS (https in production).
2. In your identity provider create a SAML application with:
   - **ACS (reply) URL:** `PUBLIC_URL/api/auth/saml/acs`
   - **Entity ID (audience):** `PUBLIC_URL/api/auth/saml/metadata` (CATS publishes its metadata at that address)
   - **NameID:** email address, or send an `email` / `mail` attribute
   - **Sign the assertion** (SHA-256). Unsigned assertions are refused.
3. Set in CATS: `SAML_ENTRY_POINT` (the IdP sign-in URL) and `SAML_IDP_CERT` (the IdP signing certificate, base64; use `|` between two certificates while rotating). Optional: `SAML_NAME`, `SAML_ISSUER`, `SAML_EMAIL_ATTR`.
4. Restart. A "Sign in with ..." button appears. Administration -> Integrations shows the status.

## What CATS checks
Signature on the assertion, audience, recipient, validity window (2 minutes of clock drift allowed), and that the sign-in began at CATS (IdP-initiated sign-in is refused). Each assertion can be used once. Unknown or suspended people are refused and logged. MFA policy for single sign-on follows the same rule as OIDC.

## Not covered
Single logout, encrypted assertions and signed requests are not implemented. Ask if your provider requires them.
