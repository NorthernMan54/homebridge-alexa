// Patches HAP-NodeJS 2.4.0-beta.2 so an insecure-mode (homebridge -I) client can stream from a camera, as the change
// proposed upstream would:
//   - A connection whose characteristic write passed the insecure-mode PIN check is marked insecure-authorized, until
//     it starts closing.
//   - ConnectionSessions.serves() and Characteristic's transient answers accept such a connection, as they accept a
//     pair-verified one.
// Without it, 2.4 refuses Setup Endpoints and RTP Streaming Control to every unpaired client.
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, 'node_modules/@homebridge/hap-nodejs/dist/lib');
const AUTHORIZED = '(connection.isAuthenticated() || (connection.insecureAuthorized === true && connection.state < 3 /* TO_BE_TEARED_DOWN */))';
const patches = [
  ['HAPServer.js', [[
    `                    response.end(JSON.stringify({ status: HAPStatus.INSUFFICIENT_PRIVILEGES }));
                    return;
                }
            }
            const writeRequest = parseJsonObject(data);`,
    `                    response.end(JSON.stringify({ status: HAPStatus.INSUFFICIENT_PRIVILEGES }));
                    return;
                }
                connection.insecureAuthorized = true;
            }
            const writeRequest = parseJsonObject(data);`,
  ]]],
  ['camera/session/ConnectionSessions.js', [[
    'return !this.destroyed && connection.isAuthenticated();',
    `return !this.destroyed && ${AUTHORIZED};`,
  ]]],
  ['Characteristic.js', [[
    `        if (!connection.isAuthenticated()) {
            this.releaseTransientAnswers(connection);`,
    `        if (!${AUTHORIZED}) {
            this.releaseTransientAnswers(connection);`,
  ]]],
];

for (const [file, edits] of patches) {
  const target = path.join(root, file);
  let source = fs.readFileSync(target, 'utf8');
  for (const [from, to] of edits) {
    if (source.includes(to)) continue;
    if (!source.includes(from)) throw new Error(`patch-insecure: ${file} does not match this HAP-NodeJS version`);
    source = source.replace(from, to);
  }
  fs.writeFileSync(target, source);
}
console.log('patch-insecure: HAP-NodeJS patched to serve insecure-mode camera clients');
