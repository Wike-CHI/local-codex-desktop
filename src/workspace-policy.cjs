'use strict';const path=require('node:path');
function isScopedWorkspace(workspace,home,explicit){if(explicit!==true)return false;const root=path.resolve(workspace),userHome=path.resolve(home);if(root.toLowerCase()===path.parse(root).root.toLowerCase())return false;const relative=path.relative(root,userHome);return relative!=='' && (relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative));}
module.exports={isScopedWorkspace};
