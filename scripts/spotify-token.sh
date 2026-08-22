#!/usr/bin/env bash
#
# Mint a Spotify access token for the TabSpot spike probes.
#
#   ./scripts/spotify-token.sh            # use the stored refresh token; full auth if there isn't one
#   ./scripts/spotify-token.sh --auth     # force the full browser consent flow
#
# Prints the access token to stdout and, on macOS, copies it to the clipboard.
# Authorization Code + PKCE — no client secret involved.
#
# The refresh token is stored OUTSIDE the repo, at ~/.config/tabspot/spotify-refresh-token (mode 600).
# Access tokens last 1 hour; the refresh token lasts until revoked, so day to day this is a no-argument
# command that prints a fresh token.

set -euo pipefail

CLIENT_ID='3504cb621cd341a6bc17754baf79080d'
REDIRECT_URI='https://example.com/callback'
SCOPES='streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state'
TOKEN_URL='https://accounts.spotify.com/api/token'
STORE="${XDG_CONFIG_HOME:-$HOME/.config}/tabspot/spotify-refresh-token"

need() { command -v "$1" >/dev/null 2>&1 || { echo "error: '$1' is required but not installed." >&2; exit 1; }; }
need curl; need jq; need openssl

# base64url with the padding stripped, per RFC 7636.
b64url() { openssl base64 | tr "+/" "-_" | tr -d "=\n"; }

# Percent-encode stdin. Input arrives on stdin, never as an argument, so secrets stay out of the
# process list (visible to any other user via ps).
urlenc() { jq -sRr @uri; }

emit() {
  local token=$1
  if command -v pbcopy >/dev/null 2>&1; then
    printf '%s' "$token" | pbcopy
    echo "Access token copied to the clipboard (valid ~1 hour; it stays there until overwritten)." >&2
  fi
  printf '%s\n' "$token"
}

# Pull the access token out of a token-endpoint response, and persist a rotated refresh token if
# Spotify sent one back. Fails loudly on an error payload rather than emitting an empty token.
consume_response() {
  local body=$1 context=$2 access refresh

  if [[ -z $body ]] || ! jq -e . >/dev/null 2>&1 <<<"$body"; then
    echo "error: $context — no valid JSON from Spotify. Raw response:" >&2
    printf '%s\n' "$body" >&2
    exit 1
  fi

  if jq -e '.error' >/dev/null 2>&1 <<<"$body"; then
    echo "error: $context — Spotify said:" >&2
    jq -r '"  \(.error): \(.error_description // "no description")"' <<<"$body" >&2
    return 1
  fi

  access=$(jq -r '.access_token // empty' <<<"$body")
  [[ -n $access ]] || { echo "error: $context — response contained no access_token." >&2; exit 1; }

  refresh=$(jq -r '.refresh_token // empty' <<<"$body")
  if [[ -n $refresh ]]; then
    # mkdir inside the umask subshell, so the directory is never briefly group/world-readable either.
    ( umask 077; mkdir -p "$(dirname "$STORE")"; printf '%s\n' "$refresh" > "$STORE" )
    chmod 700 "$(dirname "$STORE")"
    chmod 600 "$STORE"
  fi

  emit "$access"
}

full_auth() {
  local verifier challenge url code body
  verifier=$(openssl rand -base64 96 | tr -d '\n=+/' | cut -c1-64)
  challenge=$(printf '%s' "$verifier" | openssl dgst -sha256 -binary | b64url)

  url="https://accounts.spotify.com/authorize?client_id=${CLIENT_ID}&response_type=code"
  url+="&redirect_uri=$(jq -rn --arg v "$REDIRECT_URI" '$v|@uri')"
  url+="&code_challenge_method=S256&code_challenge=${challenge}"
  url+="&scope=$(jq -rn --arg v "$SCOPES" '$v|@uri')"

  cat >&2 <<MSG

Open this URL, log in as your Premium account, and click Agree:

$url

You will land on an example.com 404 page — that is expected. Copy the value of
'code=' from the address bar (everything up to the '&').

The code is single-use and expires in about a minute, so paste it promptly.

MSG

  if command -v open >/dev/null 2>&1; then
    open "$url" >/dev/null 2>&1 || true
  fi

  read -r -p 'Paste the code: ' code
  code=${code## }; code=${code%% }
  [[ -n $code ]] || { echo "error: no code entered." >&2; exit 1; }

  # Tolerate a whole URL being pasted instead of the bare code.
  if [[ $code == *'code='* ]]; then
    code=${code#*code=}
    code=${code%%&*}
  fi

  # The body goes in over stdin: the code and verifier never appear as arguments, so they are not
  # exposed in the process list. urlenc also makes this correct for values needing escaping.
  body=$(printf 'grant_type=authorization_code&code=%s&redirect_uri=%s&client_id=%s&code_verifier=%s' \
      "$(printf '%s' "$code" | urlenc)" \
      "$(printf '%s' "$REDIRECT_URI" | urlenc)" \
      "$(printf '%s' "$CLIENT_ID" | urlenc)" \
      "$(printf '%s' "$verifier" | urlenc)" \
    | curl -sS -X POST "$TOKEN_URL" \
        -H 'Content-Type: application/x-www-form-urlencoded' \
        --data-binary @-)

  consume_response "$body" 'exchanging the authorization code' || {
    echo "The code is single-use — start again with: $0 --auth" >&2
    exit 1
  }
}

refresh_auth() {
  local stored body
  stored=$(<"$STORE")
  [[ -n $stored ]] || return 1

  # Same as above: the refresh token is long-lived, so keeping it off the command line matters more
  # here than anywhere else in this script.
  body=$(printf 'grant_type=refresh_token&refresh_token=%s&client_id=%s' \
      "$(printf '%s' "$stored" | urlenc)" \
      "$(printf '%s' "$CLIENT_ID" | urlenc)" \
    | curl -sS -X POST "$TOKEN_URL" \
        -H 'Content-Type: application/x-www-form-urlencoded' \
        --data-binary @-)

  consume_response "$body" 'refreshing the token'
}

main() {
  if [[ ${1:-} == '--auth' ]]; then
    full_auth
    return
  fi

  if [[ -s $STORE ]]; then
    if refresh_auth; then
      return
    fi
    echo "Stored refresh token did not work — falling back to full authorisation." >&2
  fi

  full_auth
}

main "$@"
