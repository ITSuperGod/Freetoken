/**
 * 情报后端由客户端内置，不作为用户配置项。
 * 桌面端只负责从这里同步快照/事件，并提交链接分析与领取结果。
 */
export const INTEL_BASE_URL = 'http://token.itbaike.cn';

/** 后端写接口鉴权 Key（对应服务端 INTEL_API_KEY）；为空表示不发送 X-Api-Key。 */
export const INTEL_API_KEY = 'ft-intel-b145ea4b10d0e0ba1b152bc5af89f6cf372bc71ac74fbcf7';
