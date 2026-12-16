const { rm } = require('node:fs/promises');
const path = require('node:path');

// electronDist is the installed runtime. Omit its sample app and version marker.
module.exports = async ({ appOutDir }) => {
  for (const file of ['resources/default_app.asar', 'version']) {
    await rm(path.join(appOutDir, file), { force: true });
  }
};
