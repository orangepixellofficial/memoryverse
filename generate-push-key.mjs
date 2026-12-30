import {generateKeyPairSync} from 'node:crypto';
const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const {kty,crv,x,y,d}=privateKey.export({format:'jwk'});
process.stdout.write(JSON.stringify({kty,crv,x,y,d}));
