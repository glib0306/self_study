process.env.TS_NODE_PROJECT = 'tsconfig.electron.json';
process.env.TS_NODE_TRANSPILE_ONLY = 'true';
module.exports = { require: ['ts-node/register'], spec: ['test/**/*.test.ts'], timeout: 20000 };
