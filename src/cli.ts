const cmd = process.argv[2];

if (cmd === 'setup') {
  require('./installer/index');
} else {
  require('./index');
}
