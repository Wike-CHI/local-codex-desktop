'use strict';
// RFC 6750 b64token: ASCII only and padding, when present, is trailing.
function validateBearer(value){
 if(typeof value!=='string'||value.length>4096||(value!==''&&!/^[A-Za-z0-9._~+\/-]+=*$/.test(value)))throw Error('A2A 凭据格式无效：仅支持 ASCII 字母、数字及 - . _ ~ + /，末尾可带 =');
 return value;
}
module.exports={validateBearer};
