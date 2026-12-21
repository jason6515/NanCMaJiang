#!/usr/bin/env bash
# 部署 room 云函数（也可以直接在微信开发者工具里右键 cloudfunctions/room → 上传并部署）
# 用法：installPath=/path/to/cli envId=你的环境ID projectPath=项目绝对路径 ./uploadCloudFunction.sh

${installPath} cloud functions deploy --e ${envId} --n room --r --project ${projectPath}
