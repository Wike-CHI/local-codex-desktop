'use strict';
const {app,BrowserWindow}=require('electron');
app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});win.loadURL('data:text/html,<div id="out"></div>');});
