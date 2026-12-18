'use strict';

/**
 * 地址 → 城市识别。
 * 只依赖内置城市名，不调用外部地图服务；地址中同时出现省份和城市时，
 * 先去掉省级前缀，再按出现位置匹配，避免「吉林省长春市」被识别成吉林市。
 */

const PROVINCES = [
  '北京', '天津', '上海', '重庆',
  '河北', '山西', '辽宁', '吉林', '黑龙江', '江苏', '浙江', '安徽', '福建', '江西', '山东',
  '河南', '湖北', '湖南', '广东', '广西', '海南', '四川', '贵州', '云南', '西藏', '陕西',
  '甘肃', '青海', '宁夏', '新疆', '内蒙古', '香港', '澳门', '台湾',
];

const MUNICIPALITIES = ['北京', '上海', '天津', '重庆'];

const CAPITALS = {
  河北: '石家庄', 山西: '太原', 辽宁: '沈阳', 吉林: '长春', 黑龙江: '哈尔滨',
  江苏: '南京', 浙江: '杭州', 安徽: '合肥', 福建: '福州', 江西: '南昌',
  山东: '济南', 河南: '郑州', 湖北: '武汉', 湖南: '长沙', 广东: '广州',
  广西: '南宁', 海南: '海口', 四川: '成都', 贵州: '贵阳', 云南: '昆明',
  西藏: '拉萨', 陕西: '西安', 甘肃: '兰州', 青海: '西宁', 宁夏: '银川',
  新疆: '乌鲁木齐', 内蒙古: '呼和浩特', 香港: '香港', 澳门: '澳门', 台湾: '台北',
};

const CITY_TEXT = `
石家庄 唐山 秦皇岛 邯郸 邢台 保定 张家口 承德 沧州 廊坊 衡水
太原 大同 阳泉 长治 晋城 朔州 晋中 运城 忻州 临汾 吕梁
沈阳 大连 鞍山 抚顺 本溪 丹东 锦州 营口 阜新 辽阳 盘锦 铁岭 朝阳 葫芦岛
长春 吉林 四平 辽源 通化 白山 松原 白城 延边
哈尔滨 齐齐哈尔 鸡西 鹤岗 双鸭山 大庆 伊春 佳木斯 七台河 牡丹江 黑河 绥化 大兴安岭
南京 无锡 徐州 常州 苏州 南通 连云港 淮安 盐城 扬州 镇江 泰州 宿迁
杭州 宁波 温州 嘉兴 湖州 绍兴 金华 衢州 舟山 台州 丽水
合肥 芜湖 蚌埠 淮南 马鞍山 淮北 铜陵 安庆 黄山 滁州 阜阳 宿州 六安 亳州 池州 宣城
福州 厦门 莆田 三明 泉州 漳州 南平 龙岩 宁德
南昌 景德镇 萍乡 九江 新余 鹰潭 赣州 吉安 宜春 抚州 上饶
济南 青岛 淄博 枣庄 东营 烟台 潍坊 济宁 泰安 威海 日照 临沂 德州 聊城 滨州 菏泽
郑州 开封 洛阳 平顶山 安阳 鹤壁 新乡 焦作 濮阳 许昌 漯河 三门峡 南阳 商丘 信阳 周口 驻马店 济源
武汉 黄石 十堰 宜昌 襄阳 鄂州 荆门 孝感 荆州 黄冈 咸宁 随州 恩施
长沙 株洲 湘潭 衡阳 邵阳 岳阳 常德 张家界 益阳 郴州 永州 怀化 娄底 湘西
广州 韶关 深圳 珠海 汕头 佛山 江门 湛江 茂名 肇庆 惠州 梅州 汕尾 河源 阳江 清远 东莞 中山 潮州 揭阳 云浮
南宁 柳州 桂林 梧州 北海 防城港 钦州 贵港 玉林 百色 贺州 河池 来宾 崇左
海口 三亚 三沙 儋州
成都 自贡 攀枝花 泸州 德阳 绵阳 广元 遂宁 内江 乐山 南充 眉山 宜宾 广安 达州 雅安 巴中 资阳 阿坝 甘孜 凉山
贵阳 六盘水 遵义 安顺 毕节 铜仁 黔西南 黔东南 黔南
昆明 曲靖 玉溪 保山 昭通 丽江 普洱 临沧 楚雄 红河 文山 西双版纳 大理 德宏 怒江 迪庆
拉萨 日喀则 昌都 林芝 山南 那曲 阿里
西安 铜川 宝鸡 咸阳 渭南 延安 汉中 榆林 安康 商洛
兰州 嘉峪关 金昌 白银 天水 武威 张掖 平凉 酒泉 庆阳 定西 陇南 临夏 甘南
西宁 海东 海北 黄南 海南州 果洛 玉树 海西
银川 石嘴山 吴忠 固原 中卫
乌鲁木齐 克拉玛依 吐鲁番 哈密 昌吉 博尔塔拉 巴音郭楞 阿克苏 克孜勒苏 喀什 和田 伊犁 塔城 阿勒泰
呼和浩特 包头 乌海 赤峰 通辽 鄂尔多斯 呼伦贝尔 巴彦淖尔 乌兰察布 兴安盟 锡林郭勒 阿拉善
台北 新北 桃园 台中 台南 高雄 基隆 新竹 嘉义
`;

const CITIES = [...new Set(CITY_TEXT.split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length || a.localeCompare(b));

function stripProvince(value) {
  let text = value;
  let province = '';
  let bestIndex = Infinity;
  for (const p of PROVINCES) {
    const idx = text.indexOf(p);
    if (idx >= 0 && idx < bestIndex) {
      bestIndex = idx;
      province = p;
    }
  }
  if (!province) return { text, province: '' };
  // 去掉省级名称及其后的行政区划后缀；保留城市部分继续匹配
  text = text.slice(0, bestIndex) + text.slice(bestIndex + province.length);
  text = text.replace(/^(省|市|自治区|壮族自治区|回族自治区|维吾尔自治区|特别行政区)/, '');
  return { text, province };
}

function detectCity(address) {
  const raw = String(address || '').replace(/\s+/g, '');
  if (!raw) return '';

  for (const city of MUNICIPALITIES) {
    if (raw.includes(city)) return city;
  }

  const { text, province } = stripProvince(raw);
  let best = '';
  let bestIndex = Infinity;
  for (const city of CITIES) {
    const idx = text.indexOf(city);
    if (idx < 0) continue;
    if (idx < bestIndex || (idx === bestIndex && city.length > best.length)) {
      best = city;
      bestIndex = idx;
    }
  }
  if (best) return best;

  // 未收录的县级市 / 地区，退化为「XX市」「XX地区」的文本提取
  const match = text.match(/^([\u4e00-\u9fa5]{2,6}?)(?:市|地区|自治州|盟)/);
  if (match) return match[1];

  return CAPITALS[province] || '';
}

module.exports = { CITIES, PROVINCES, CAPITALS, detectCity };
