import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ADM1_PATH = path.join(ROOT_DIR, 'public', 'content', 'packs', 'egypt', 'adm1.json');
const CENTERS_OUT_PATH = path.join(ROOT_DIR, 'public', 'content', 'packs', 'egypt', 'centers.json');
const TMP_RAW_DIR = path.join(ROOT_DIR, 'scripts', '.tmp-raw');
const HDX_ZIP_PATH = path.join(TMP_RAW_DIR, 'egy_admin_boundaries.geojson.zip');
const HDX_ADM2_PATH = path.join(TMP_RAW_DIR, 'egy_admin2.geojson');
const GB_ADM2_PATH = path.join(TMP_RAW_DIR, 'geoBoundaries-EGY-ADM2.geojson');
const OPTIONAL_REF_DATA_PATH = 'E:\\Map game\\content\\egypt\\data.json';

const HDX_PACKAGE_API = 'https://data.humdata.org/api/3/action/package_show?id=cod-ab-egy';
const GEOBOUNDARIES_API = 'https://www.geoboundaries.org/api/current/gbOpen/EGY/ADM2/';

// Self-contained verified governorate metadata (100% symmetric neighbors, aligned with adm1.json).
// If OPTIONAL_REF_DATA_PATH is accessible during build, values are cross-checked against it.
const VERIFIED_GOVERNORATES = [
  { id: 'EG-01', isoCode: 'EG-ALX', nameAr: 'الإسكندرية', regionId: 'delta', neighbors: ['EG-02', 'EG-25'] },
  { id: 'EG-02', isoCode: 'EG-BH', nameAr: 'البحيرة', regionId: 'delta', neighbors: ['EG-01', 'EG-03', 'EG-04', 'EG-08', 'EG-15', 'EG-25'] },
  { id: 'EG-03', isoCode: 'EG-KFS', nameAr: 'كفر الشيخ', regionId: 'delta', neighbors: ['EG-02', 'EG-04', 'EG-05'] },
  { id: 'EG-04', isoCode: 'EG-GH', nameAr: 'الغربية', regionId: 'delta', neighbors: ['EG-02', 'EG-03', 'EG-05', 'EG-08'] },
  { id: 'EG-05', isoCode: 'EG-DK', nameAr: 'الدقهلية', regionId: 'delta', neighbors: ['EG-03', 'EG-04', 'EG-06', 'EG-07', 'EG-09', 'EG-16'] },
  { id: 'EG-06', isoCode: 'EG-DT', nameAr: 'دمياط', regionId: 'delta', neighbors: ['EG-05'] },
  { id: 'EG-07', isoCode: 'EG-SHR', nameAr: 'الشرقية', regionId: 'delta', neighbors: ['EG-05', 'EG-09', 'EG-10', 'EG-14', 'EG-16'] },
  { id: 'EG-08', isoCode: 'EG-MNF', nameAr: 'المنوفية', regionId: 'delta', neighbors: ['EG-02', 'EG-04', 'EG-15', 'EG-16'] },
  { id: 'EG-09', isoCode: 'EG-PTS', nameAr: 'بورسعيد', regionId: 'canal_sinai', neighbors: ['EG-05', 'EG-07', 'EG-10', 'EG-12'] },
  { id: 'EG-10', isoCode: 'EG-IS', nameAr: 'الإسماعيلية', regionId: 'canal_sinai', neighbors: ['EG-07', 'EG-09', 'EG-11', 'EG-12', 'EG-14'] },
  { id: 'EG-11', isoCode: 'EG-SUZ', nameAr: 'السويس', regionId: 'canal_sinai', neighbors: ['EG-10', 'EG-12', 'EG-13', 'EG-14', 'EG-15', 'EG-18', 'EG-27'] },
  { id: 'EG-12', isoCode: 'EG-SIN', nameAr: 'شمال سيناء', regionId: 'canal_sinai', neighbors: ['EG-09', 'EG-10', 'EG-11', 'EG-13'] },
  { id: 'EG-13', isoCode: 'EG-JS', nameAr: 'جنوب سيناء', regionId: 'canal_sinai', neighbors: ['EG-11', 'EG-12'] },
  { id: 'EG-14', isoCode: 'EG-C', nameAr: 'القاهرة', regionId: 'greater_cairo', neighbors: ['EG-07', 'EG-10', 'EG-11', 'EG-15', 'EG-16'] },
  { id: 'EG-15', isoCode: 'EG-GZ', nameAr: 'الجيزة', regionId: 'greater_cairo', neighbors: ['EG-02', 'EG-08', 'EG-11', 'EG-14', 'EG-16', 'EG-17', 'EG-18', 'EG-19', 'EG-25', 'EG-26'] },
  { id: 'EG-16', isoCode: 'EG-KB', nameAr: 'القليوبية', regionId: 'greater_cairo', neighbors: ['EG-05', 'EG-07', 'EG-08', 'EG-14', 'EG-15'] },
  { id: 'EG-17', isoCode: 'EG-FYM', nameAr: 'الفيوم', regionId: 'greater_cairo', neighbors: ['EG-15', 'EG-18'] },
  { id: 'EG-18', isoCode: 'EG-BNS', nameAr: 'بني سويف', regionId: 'upper_egypt', neighbors: ['EG-11', 'EG-15', 'EG-17', 'EG-19', 'EG-27'] },
  { id: 'EG-19', isoCode: 'EG-MN', nameAr: 'المنيا', regionId: 'upper_egypt', neighbors: ['EG-15', 'EG-18', 'EG-20', 'EG-26', 'EG-27'] },
  { id: 'EG-20', isoCode: 'EG-AST', nameAr: 'أسيوط', regionId: 'upper_egypt', neighbors: ['EG-19', 'EG-21', 'EG-26', 'EG-27'] },
  { id: 'EG-21', isoCode: 'EG-SHG', nameAr: 'سوهاج', regionId: 'upper_egypt', neighbors: ['EG-20', 'EG-22', 'EG-26', 'EG-27'] },
  { id: 'EG-22', isoCode: 'EG-KN', nameAr: 'قنا', regionId: 'upper_egypt', neighbors: ['EG-21', 'EG-23', 'EG-26', 'EG-27'] },
  { id: 'EG-23', isoCode: 'EG-LX', nameAr: 'الأقصر', regionId: 'upper_egypt', neighbors: ['EG-22', 'EG-24', 'EG-26', 'EG-27'] },
  { id: 'EG-24', isoCode: 'EG-ASN', nameAr: 'أسوان', regionId: 'upper_egypt', neighbors: ['EG-23', 'EG-26', 'EG-27'] },
  { id: 'EG-25', isoCode: 'EG-MT', nameAr: 'مطروح', regionId: 'frontier', neighbors: ['EG-01', 'EG-02', 'EG-15', 'EG-26'] },
  { id: 'EG-26', isoCode: 'EG-WAD', nameAr: 'الوادي الجديد', regionId: 'frontier', neighbors: ['EG-15', 'EG-19', 'EG-20', 'EG-21', 'EG-22', 'EG-23', 'EG-24', 'EG-25'] },
  { id: 'EG-27', isoCode: 'EG-BA', nameAr: 'البحر الأحمر', regionId: 'frontier', neighbors: ['EG-11', 'EG-18', 'EG-19', 'EG-20', 'EG-21', 'EG-22', 'EG-23', 'EG-24'] },
];

/**
 * Audited CAPMAS ADM2 normalization, police-section merging, and Arabic naming specification.
 * Every entry maps real CAPMAS ADM2 features (matched by normalized adm2_name within each governorate)
 * to a clean Arabic administrative unit (4..14 entries per governorate).
 * Uninhabited tracts (Zemam Out, North Coast, Port/Customs micro-zones) are explicitly excluded.
 */
const GOVERNORATE_UNIT_SPECS = {
  // EG-01 الإسكندرية (Urban + West Frontier): 8 well-spaced major districts/cities
  'EG-01': [
    { slug: 'montaza', nameAr: 'المنتزه', kind: 'district', isCapital: false, match: ['First Al Montaza', 'Second Al Montaza'] },
    { slug: 'sidi-gaber', nameAr: 'سيدي جابر', kind: 'district', isCapital: true, match: ['Sidi Gaber', 'Bab Shareq'] },
    { slug: 'gomrok', nameAr: 'الجمرك', kind: 'district', isCapital: false, match: ['El Gomrok', 'El Mansheya'] },
    { slug: 'moharam-bik', nameAr: 'محرم بك', kind: 'district', isCapital: false, match: ['Moharem Bik', 'Karmouz'] },
    { slug: 'dekheila', nameAr: 'الدخيلة', kind: 'district', isCapital: false, match: ['Al Dakhilah', 'Mina El Basal'] },
    { slug: 'ameria', nameAr: 'العامرية', kind: 'district', isCapital: false, match: ['First Al Ameria', 'Second Al Ameria'] },
    { slug: 'borg-al-arab', nameAr: 'برج العرب', kind: 'markaz', isCapital: false, match: ['Borg Alarab'] },
    { slug: 'new-borg-al-arab', nameAr: 'برج العرب الجديدة', kind: 'city', isCapital: false, match: ['New Borg Alarab City'] },
  ],

  // EG-02 البحيرة: 14 major well-spaced centers/cities
  'EG-02': [
    { slug: 'damanhour', nameAr: 'دمنهور', kind: 'markaz', isCapital: true, match: ['Kesm Damanhour', 'Damanhour'] },
    { slug: 'kafr-el-dawar', nameAr: 'كفر الدوار', kind: 'markaz', isCapital: false, match: ['Kesm Kafr El Dawar', 'Kafr El Dawar'] },
    { slug: 'rashid', nameAr: 'رشيد', kind: 'markaz', isCapital: false, match: ['Rashed'] },
    { slug: 'idku', nameAr: 'إدكو', kind: 'markaz', isCapital: false, match: ['Idko'] },
    { slug: 'abu-homus', nameAr: 'أبو حمص', kind: 'markaz', isCapital: false, match: ['Abu Homus'] },
    { slug: 'abu-al-matameer', nameAr: 'أبو المطامير', kind: 'markaz', isCapital: false, match: ['Abu Al Matameer'] },
    { slug: 'housh-issa', nameAr: 'حوش عيسى', kind: 'markaz', isCapital: false, match: ['Housh Issa'] },
    { slug: 'mahmoudia', nameAr: 'المحمودية', kind: 'markaz', isCapital: false, match: ['Al Mahmoudia'] },
    { slug: 'delengat', nameAr: 'الدلنجات', kind: 'markaz', isCapital: false, match: ['Dilinjat'] },
    { slug: 'itay-al-barud', nameAr: 'إيتاي البارود', kind: 'markaz', isCapital: false, match: ['Itay Al Barud'] },
    { slug: 'kom-hamada', nameAr: 'كوم حمادة', kind: 'markaz', isCapital: false, match: ['Kom Hamada'] },
    { slug: 'badr', nameAr: 'بدر', kind: 'markaz', isCapital: false, match: ['Badr'] },
    { slug: 'wadi-al-natroun', nameAr: 'وادي النطرون', kind: 'markaz', isCapital: false, match: ['Wadi Al Natroun'] },
    { slug: 'new-nubariya', nameAr: 'النوبارية الجديدة', kind: 'city', isCapital: false, match: ['Kesm Gharb Al Nobareyah'] },
  ],

  // EG-03 كفر الشيخ: All 10 official marakiz
  'EG-03': [
    { slug: 'kafr-el-sheikh', nameAr: 'كفر الشيخ', kind: 'markaz', isCapital: true, match: ['Kesm First Kafr El Sheikh', 'Kesm Second Kafr El Sheikh', 'Kafr El Sheikh'] },
    { slug: 'desouk', nameAr: 'دسوق', kind: 'markaz', isCapital: false, match: ['Kesm Desouk', 'Desouk'] },
    { slug: 'fuwah', nameAr: 'فوه', kind: 'markaz', isCapital: false, match: ['Fouh'] },
    { slug: 'motobes', nameAr: 'مطوبس', kind: 'markaz', isCapital: false, match: ['Motobes'] },
    { slug: 'burullus', nameAr: 'البرلس', kind: 'markaz', isCapital: false, match: ['Al Borlous'] },
    { slug: 'hamoul', nameAr: 'الحامول', kind: 'markaz', isCapital: false, match: ['Al Hamoul'] },
    { slug: 'bila', nameAr: 'بيلا', kind: 'markaz', isCapital: false, match: ['Kesm Bella', 'Bella'] },
    { slug: 'riyad', nameAr: 'الرياض', kind: 'markaz', isCapital: false, match: ['Al Ryad'] },
    { slug: 'sidi-salim', nameAr: 'سيدي سالم', kind: 'markaz', isCapital: false, match: ['Sidi Salim'] },
    { slug: 'qallin', nameAr: 'قلين', kind: 'markaz', isCapital: false, match: ['Qleen'] },
  ],

  // EG-04 الغربية: All 8 official marakiz
  'EG-04': [
    { slug: 'tanta', nameAr: 'طنطا', kind: 'markaz', isCapital: true, match: ['Kesm First Tanta', 'Kesm Second Tanta', 'Tanta'] },
    { slug: 'mahalla-al-kubra', nameAr: 'المحلة الكبرى', kind: 'markaz', isCapital: false, match: ['Kesm First Al Mahla Al Kobra', 'Kesm Second Al Mahla Al Kobra', 'Kesm Third Al Mahla Al Kobra', 'Al Mahla Al Kobra'] },
    { slug: 'kafr-el-zayat', nameAr: 'كفر الزيات', kind: 'markaz', isCapital: false, match: ['Kafr Al Zayat'] },
    { slug: 'zefta', nameAr: 'زفتى', kind: 'markaz', isCapital: false, match: ['Kesm Zefta', 'Zefta'] },
    { slug: 'samannoud', nameAr: 'سمنود', kind: 'markaz', isCapital: false, match: ['Samnoud'] },
    { slug: 'santa', nameAr: 'السنطة', kind: 'markaz', isCapital: false, match: ['Al Santa'] },
    { slug: 'basyoun', nameAr: 'بسيون', kind: 'markaz', isCapital: false, match: ['Basion'] },
    { slug: 'qutur', nameAr: 'قطور', kind: 'markaz', isCapital: false, match: ['Ktour'] },
  ],

  // EG-05 الدقهلية: 14 major well-spaced centers/cities
  'EG-05': [
    { slug: 'mansoura', nameAr: 'المنصورة', kind: 'markaz', isCapital: true, match: ['Kesm First Mansoura', 'Kesm Second Mansoura', 'Mansoura'] },
    { slug: 'talkha', nameAr: 'طلخا', kind: 'markaz', isCapital: false, match: ['Talkha'] },
    { slug: 'mit-ghamr', nameAr: 'ميت غمر', kind: 'markaz', isCapital: false, match: ['Kesm Meet Ghamr', 'Meet Ghamr'] },
    { slug: 'sinbillawin', nameAr: 'السنبلاوين', kind: 'markaz', isCapital: false, match: ['El Senbellawein'] },
    { slug: 'aga', nameAr: 'أجا', kind: 'markaz', isCapital: false, match: ['Aga'] },
    { slug: 'belqas', nameAr: 'بلقاس', kind: 'markaz', isCapital: false, match: ['Belkas'] },
    { slug: 'gamasa', nameAr: 'جمصة', kind: 'city', isCapital: false, match: ['Kesm Gamash'] },
    { slug: 'shirbin', nameAr: 'شربين', kind: 'markaz', isCapital: false, match: ['Shrbeen'] },
    { slug: 'dekernes', nameAr: 'دكرنس', kind: 'markaz', isCapital: false, match: ['Dekrness'] },
    { slug: 'minyat-el-nasr', nameAr: 'منية النصر', kind: 'markaz', isCapital: false, match: ['Menyet El Nasr'] },
    { slug: 'manzala', nameAr: 'المنزلة', kind: 'markaz', isCapital: false, match: ['Al Manzalah'] },
    { slug: 'matariya', nameAr: 'المطرية', kind: 'markaz', isCapital: false, match: ['Matrya'] },
    { slug: 'gamaliya', nameAr: 'الجمالية', kind: 'markaz', isCapital: false, match: ['Gamaleya'] },
    { slug: 'tami-al-amdid', nameAr: 'تمي الأمديد', kind: 'markaz', isCapital: false, match: ['Tami Al Amdid'] },
  ],

  // EG-06 دمياط: All 8 real centers/cities
  'EG-06': [
    { slug: 'damietta', nameAr: 'دمياط', kind: 'markaz', isCapital: true, match: ['First Damietta', 'Second Damietta', 'Damietta'] },
    { slug: 'faraskour', nameAr: 'فارسكور', kind: 'markaz', isCapital: false, match: ['Faraskour'] },
    { slug: 'zarqa', nameAr: 'الزرقا', kind: 'markaz', isCapital: false, match: ['Al Zorka'] },
    { slug: 'kafr-saad', nameAr: 'كفر سعد', kind: 'markaz', isCapital: false, match: ['Kafr Saad'] },
    { slug: 'kafr-el-batikh', nameAr: 'كفر البطيخ', kind: 'markaz', isCapital: false, match: ['Kafr El Batikh'] },
    { slug: 'new-damietta', nameAr: 'دمياط الجديدة', kind: 'city', isCapital: false, match: ['New Damietta City'] },
    { slug: 'ras-el-bar', nameAr: 'رأس البر', kind: 'city', isCapital: false, match: ['Ras El Bar'] },
    { slug: 'al-saru', nameAr: 'السرو', kind: 'city', isCapital: false, match: ['Alsuruw'] },
  ],

  // EG-07 الشرقية: 14 major well-spaced centers/cities
  'EG-07': [
    { slug: 'zagazig', nameAr: 'الزقازيق', kind: 'markaz', isCapital: true, match: ['First Zakzeeq', 'Second Zakzeeq', 'Al Zakazeek'] },
    { slug: '10th-of-ramadan', nameAr: 'العاشر من رمضان', kind: 'city', isCapital: false, match: ['First 10Th Ramdan', 'Second 10Th Ramdan'] },
    { slug: 'bilbeis', nameAr: 'بلبيس', kind: 'markaz', isCapital: false, match: ['Belbes'] },
    { slug: 'minya-al-qamh', nameAr: 'منيا القمح', kind: 'markaz', isCapital: false, match: ['Menia Al Kamah'] },
    { slug: 'mashtoul-al-souk', nameAr: 'مشتول السوق', kind: 'markaz', isCapital: false, match: ['Mashtoul Al Souk'] },
    { slug: 'abu-hammad', nameAr: 'أبو حماد', kind: 'markaz', isCapital: false, match: ['Abu Hamad'] },
    { slug: 'hihya', nameAr: 'ههيا', kind: 'markaz', isCapital: false, match: ['Hihia'] },
    { slug: 'diyarb-negm', nameAr: 'ديرب نجم', kind: 'markaz', isCapital: false, match: ['Derb Negm'] },
    { slug: 'abu-kabir', nameAr: 'أبو كبير', kind: 'markaz', isCapital: false, match: ['Abu Kbeer'] },
    { slug: 'faqous', nameAr: 'فاقوس', kind: 'markaz', isCapital: false, match: ['Kesm Faqous', 'Faqous'] },
    { slug: 'husseiniya', nameAr: 'الحسينية', kind: 'markaz', isCapital: false, match: ['Al Housinia'] },
    { slug: 'kafr-saqr', nameAr: 'كفر صقر', kind: 'markaz', isCapital: false, match: ['Kafr Saqr'] },
    { slug: 'awlad-saqr', nameAr: 'أولاد صقر', kind: 'markaz', isCapital: false, match: ['Awlad Sakr'] },
    { slug: 'new-salhiya', nameAr: 'الصالحية الجديدة', kind: 'city', isCapital: false, match: ['Kesm New Salhia'] },
  ],

  // EG-08 المنوفية: All 10 official marakiz & cities
  'EG-08': [
    { slug: 'shibin-el-kom', nameAr: 'شبين الكوم', kind: 'markaz', isCapital: true, match: ['Kesm Shbeen Al Koum', 'Shbeen Al Koum'] },
    { slug: 'menouf', nameAr: 'منوف', kind: 'markaz', isCapital: false, match: ['Kesm Menouf', 'Menouf'] },
    { slug: 'ashmoun', nameAr: 'أشمون', kind: 'markaz', isCapital: false, match: ['Ashmoun'] },
    { slug: 'bagour', nameAr: 'الباجور', kind: 'markaz', isCapital: false, match: ['Al Bagour'] },
    { slug: 'quesna', nameAr: 'قويسنا', kind: 'markaz', isCapital: false, match: ['Quesina'] },
    { slug: 'birket-el-saba', nameAr: 'بركة السبع', kind: 'markaz', isCapital: false, match: ['Berket Al Sabea'] },
    { slug: 'tala', nameAr: 'تلا', kind: 'markaz', isCapital: false, match: ['Talla'] },
    { slug: 'shohada', nameAr: 'الشهداء', kind: 'markaz', isCapital: false, match: ['Al Shohdaa'] },
    { slug: 'sers-el-lyan', nameAr: 'سرس الليان', kind: 'city', isCapital: false, match: ['Sares Allian'] },
    { slug: 'sadat-city', nameAr: 'السادات', kind: 'city', isCapital: false, match: ['Al Sadaat'] },
  ],

  // EG-09 بورسعيد (Urban): 6 well-spaced major districts/cities
  'EG-09': [
    { slug: 'al-sharq', nameAr: 'الشرق', kind: 'district', isCapital: true, match: ['Al Sharq', 'El Arab'] },
    { slug: 'al-zohour', nameAr: 'الزهور', kind: 'district', isCapital: false, match: ['Al Zohour', 'Al Manakh'] },
    { slug: 'al-manasra', nameAr: 'المناصرة', kind: 'district', isCapital: false, match: ['Al Mansera'] },
    { slug: 'al-ganoub', nameAr: 'الجنوب', kind: 'district', isCapital: false, match: ['First Al Ganoub', 'Second Al Ganoub'] },
    { slug: 'port-fuad', nameAr: 'بورفؤاد', kind: 'city', isCapital: false, match: ['First Port Fuad', 'Second Port Fuad'] },
    { slug: 'sharq-al-tafreea', nameAr: 'شرق التفريعة', kind: 'district', isCapital: false, match: ['Shareq Al Tafreaa'] },
  ],

  // EG-10 الإسماعيلية: All 7 real centers/cities
  'EG-10': [
    { slug: 'ismailia', nameAr: 'الإسماعيلية', kind: 'markaz', isCapital: true, match: ['First Ismailia', 'Second Ismailia', 'Third Ismailia', 'Ismailia'] },
    { slug: 'qantara-west', nameAr: 'القنطرة غرب', kind: 'markaz', isCapital: false, match: ['El Qantara Gharb'] },
    { slug: 'qantara-east', nameAr: 'القنطرة شرق', kind: 'markaz', isCapital: false, match: ['El Qantara Sharq'] },
    { slug: 'fayed', nameAr: 'فايد', kind: 'markaz', isCapital: false, match: ['Fayed'] },
    { slug: 'abu-suweir', nameAr: 'أبو صوير', kind: 'markaz', isCapital: false, match: ['Abu Sweir'] },
    { slug: 'tall-al-kabir', nameAr: 'التل الكبير', kind: 'markaz', isCapital: false, match: ['Al Tal Al Kbeer'] },
    { slug: 'new-qassasin', nameAr: 'القصاصين الجديدة', kind: 'markaz', isCapital: false, match: ['New El Kasasin'] },
  ],

  // EG-11 السويس (Urban): All 5 official districts
  'EG-11': [
    { slug: 'suez', nameAr: 'السويس', kind: 'district', isCapital: true, match: ['Suez'] },
    { slug: 'arbaeen', nameAr: 'الأربعين', kind: 'district', isCapital: false, match: ['Al Arbeen'] },
    { slug: 'ataqa', nameAr: 'عتاقة', kind: 'district', isCapital: false, match: ['Ataka'] },
    { slug: 'faisal', nameAr: 'فيصل', kind: 'district', isCapital: false, match: ['Faisel'] },
    { slug: 'ganayen', nameAr: 'الجناين', kind: 'district', isCapital: false, match: ['Al Gnayen'] },
  ],

  // EG-12 شمال سيناء: All 8 real units
  'EG-12': [
    { slug: 'arish', nameAr: 'العريش', kind: 'city', isCapital: true, match: ['First Arish', 'Second Arish', 'Third Arish', 'Fourth Arish'] },
    { slug: 'bir-al-abd', nameAr: 'بئر العبد', kind: 'markaz', isCapital: false, match: ['Bir Al Abd'] },
    { slug: 'romana', nameAr: 'رمانة', kind: 'markaz', isCapital: false, match: ['Remanah'] },
    { slug: 'hasna', nameAr: 'الحسنة', kind: 'markaz', isCapital: false, match: ['Hasna'] },
    { slug: 'nekhel', nameAr: 'نخل', kind: 'markaz', isCapital: false, match: ['Nekhel'] },
    { slug: 'qusayma', nameAr: 'القسيمة', kind: 'markaz', isCapital: false, match: ['Al Qusaymah'] },
    { slug: 'sheikh-zuweid', nameAr: 'الشيخ زويد', kind: 'markaz', isCapital: false, match: ['Sheikh Zuweid'] },
    { slug: 'rafah', nameAr: 'رفح', kind: 'markaz', isCapital: false, match: ['Rafah'] },
  ],

  // EG-13 جنوب سيناء: All 9 official cities
  'EG-13': [
    { slug: 'el-tor', nameAr: 'الطور', kind: 'city', isCapital: true, match: ['El Tor'] },
    { slug: 'sharm-el-sheikh', nameAr: 'شرم الشيخ', kind: 'city', isCapital: false, match: ['First Sharm El Sheikh', 'Second Sharm El Sheikh'] },
    { slug: 'dahab', nameAr: 'دهب', kind: 'city', isCapital: false, match: ['Dahab'] },
    { slug: 'nuweiba', nameAr: 'نويبع', kind: 'city', isCapital: false, match: ['Nuweibaa'] },
    { slug: 'taba', nameAr: 'طابا', kind: 'city', isCapital: false, match: ['Taba'] },
    { slug: 'saint-catherine', nameAr: 'سانت كاترين', kind: 'city', isCapital: false, match: ['Saint Catherine'] },
    { slug: 'ras-sedr', nameAr: 'رأس سدر', kind: 'city', isCapital: false, match: ['Ras Sedr'] },
    { slug: 'abu-rudeis', nameAr: 'أبو رديس', kind: 'city', isCapital: false, match: ['Abu Rudeis'] },
    { slug: 'abu-zenima', nameAr: 'أبو زنيمة', kind: 'city', isCapital: false, match: ['Abu Zenima'] },
  ],

  // EG-14 القاهرة (Urban): 10 well-spaced major districts & new cities
  'EG-14': [
    { slug: 'abdeen', nameAr: 'عابدين', kind: 'district', isCapital: true, match: ['Abdeen', 'Qasr El Nil', 'Al Azbakia'] },
    { slug: 'shubra', nameAr: 'شبرا', kind: 'district', isCapital: false, match: ['Shubra', 'Rod El Farag', 'Al Sahel'] },
    { slug: 'heliopolis', nameAr: 'مصر الجديدة', kind: 'district', isCapital: false, match: ['Masr Al Jadidah', 'Al Nozha'] },
    { slug: 'nasr-city', nameAr: 'مدينة نصر', kind: 'district', isCapital: false, match: ['First Nasr City', 'Second Nasr City'] },
    { slug: 'al-salam', nameAr: 'السلام', kind: 'district', isCapital: false, match: ['First Al Salam', 'Second Al Salam'] },
    { slug: 'maadi', nameAr: 'المعادي', kind: 'district', isCapital: false, match: ['Maadi', 'Al Bsateen'] },
    { slug: 'helwan', nameAr: 'حلوان', kind: 'district', isCapital: false, match: ['Helwan', 'Al Maasarah', 'Al Tebin'] },
    { slug: 'new-cairo', nameAr: 'القاهرة الجديدة', kind: 'city', isCapital: false, match: ['First New Cairo', 'Second New Cairo', 'Third New Cairo'] },
    { slug: 'shorouk', nameAr: 'الشروق', kind: 'city', isCapital: false, match: ['Al Shrouk'] },
    { slug: 'badr', nameAr: 'بدر', kind: 'city', isCapital: false, match: ['Badr'] },
  ],

  // EG-15 الجيزة (Hybrid Urban + Rural + Oasis): 10 well-spaced major districts/cities/marakiz
  'EG-15': [
    { slug: 'giza', nameAr: 'الجيزة', kind: 'district', isCapital: true, match: ['Giza', 'Dokki', 'Al Agouzah'] },
    { slug: 'imbaba', nameAr: 'إمبابة', kind: 'district', isCapital: false, match: ['Imbaba', 'Al Waraq'] },
    { slug: 'al-ahram', nameAr: 'الهرم', kind: 'district', isCapital: false, match: ['Al Ahram'] },
    { slug: '6th-of-october', nameAr: 'السادس من أكتوبر', kind: 'city', isCapital: false, match: ['First 6Th October', 'Second 6Th October', 'Third 6Th October'] },
    { slug: 'manshiyat-al-qanatir', nameAr: 'منشأة القناطر', kind: 'markaz', isCapital: false, match: ['Manshiyyat Al Qanatir'] },
    { slug: 'badrasheen', nameAr: 'البدرشين', kind: 'markaz', isCapital: false, match: ['Al Badrasheen'] },
    { slug: 'ayat', nameAr: 'العياط', kind: 'markaz', isCapital: false, match: ['Al Ayat'] },
    { slug: 'saff', nameAr: 'الصف', kind: 'markaz', isCapital: false, match: ['Al Saf'] },
    { slug: 'atfih', nameAr: 'أطفيح', kind: 'markaz', isCapital: false, match: ['Atfeh'] },
    { slug: 'bahariya-oasis', nameAr: 'الواحات البحرية', kind: 'markaz', isCapital: false, match: ['Al Wahaat'] },
  ],

  // EG-16 القليوبية: All 11 official centers & cities preserved completely
  'EG-16': [
    { slug: 'banha', nameAr: 'بنها', kind: 'markaz', isCapital: true, match: ['Kesm First Banha', 'Kesm Second Banha', 'Banha'] },
    { slug: 'toukh', nameAr: 'طوخ', kind: 'markaz', isCapital: false, match: ['Tokh'] },
    { slug: 'qalyub', nameAr: 'قليوب', kind: 'markaz', isCapital: false, match: ['Kesm Qaluoib', 'Qaluoib'] },
    { slug: 'shubra-el-kheima', nameAr: 'شبرا الخيمة', kind: 'city', isCapital: false, match: ['First Shubra Al Khaymah', 'Second Shubra Al Khaymah'] },
    { slug: 'qanatir-khayriya', nameAr: 'القناطر الخيرية', kind: 'markaz', isCapital: false, match: ['Al Qanatir Al Khayriyyah'] },
    { slug: 'shibin-el-qanatir', nameAr: 'شبين القناطر', kind: 'markaz', isCapital: false, match: ['Shbeen Al Kanater'] },
    { slug: 'khanka', nameAr: 'الخانكة', kind: 'markaz', isCapital: false, match: ['Kesm Al Khanka', 'Al Khanka'] },
    { slug: 'kafr-shukr', nameAr: 'كفر شكر', kind: 'markaz', isCapital: false, match: ['Kafr Shokr'] },
    { slug: 'qaha', nameAr: 'قها', kind: 'city', isCapital: false, match: ['Kesm Qaha'] },
    { slug: 'obour', nameAr: 'العبور', kind: 'city', isCapital: false, match: ['Al Obour'] },
    { slug: 'khusus', nameAr: 'الخصوص', kind: 'city', isCapital: false, match: ['Al Khsous'] },
  ],

  // EG-17 الفيوم: All 8 real centers/cities
  'EG-17': [
    { slug: 'faiyum', nameAr: 'الفيوم', kind: 'markaz', isCapital: true, match: ['Kesm First Fayoum', 'Kesm Second Fayoum', 'Fayoum'] },
    { slug: 'tamiya', nameAr: 'طامية', kind: 'markaz', isCapital: false, match: ['Tamiyyah'] },
    { slug: 'sinnuris', nameAr: 'سنورس', kind: 'markaz', isCapital: false, match: ['Sanours'] },
    { slug: 'ibshaway', nameAr: 'إبشواي', kind: 'markaz', isCapital: false, match: ['Ibshaway'] },
    { slug: 'itsa', nameAr: 'إطسا', kind: 'markaz', isCapital: false, match: ['Atsa'] },
    { slug: 'youssef-el-seddik', nameAr: 'يوسف الصديق', kind: 'markaz', isCapital: false, match: ['Yousef Al Sedik'] },
    { slug: 'new-faiyum', nameAr: 'الفيوم الجديدة', kind: 'city', isCapital: false, match: ['New Fayoum City'] },
    { slug: 'shawashna', nameAr: 'الشواشنة', kind: 'markaz', isCapital: false, match: ['Al Shawashnah'] },
  ],

  // EG-18 بني سويف: All 8 real centers/cities
  'EG-18': [
    { slug: 'beni-suef', nameAr: 'بني سويف', kind: 'markaz', isCapital: true, match: ['Kesm Beni Suef', 'Beni Suef'] },
    { slug: 'new-beni-suef', nameAr: 'بني سويف الجديدة', kind: 'city', isCapital: false, match: ['New Beni Suef City'] },
    { slug: 'wasta', nameAr: 'الواسطى', kind: 'markaz', isCapital: false, match: ['Al Wasta'] },
    { slug: 'nasser', nameAr: 'ناصر', kind: 'markaz', isCapital: false, match: ['Naser'] },
    { slug: 'ehnasia', nameAr: 'إهناسيا', kind: 'markaz', isCapital: false, match: ['Ahnasia'] },
    { slug: 'biba', nameAr: 'ببا', kind: 'markaz', isCapital: false, match: ['Beba'] },
    { slug: 'sumusta', nameAr: 'سمسطا', kind: 'markaz', isCapital: false, match: ['Samsta'] },
    { slug: 'fashn', nameAr: 'الفشن', kind: 'markaz', isCapital: false, match: ['Al Fashen'] },
  ],

  // EG-19 المنيا: All 10 real centers & cities
  'EG-19': [
    { slug: 'minya', nameAr: 'المنيا', kind: 'markaz', isCapital: true, match: ['Kesm First Menia', 'Kesm Second Menia', 'Kesm Third Menia', 'Menia'] },
    { slug: 'new-minya', nameAr: 'المنيا الجديدة', kind: 'city', isCapital: false, match: ['New Menia City'] },
    { slug: 'abu-qirqas', nameAr: 'أبو قرقاص', kind: 'markaz', isCapital: false, match: ['Abu Korkas'] },
    { slug: 'mallawi', nameAr: 'ملوي', kind: 'markaz', isCapital: false, match: ['Kesm Malwai', 'Malwai'] },
    { slug: 'deir-mawas', nameAr: 'دير مواس', kind: 'markaz', isCapital: false, match: ['Daer Mwas'] },
    { slug: 'samalut', nameAr: 'سمالوط', kind: 'markaz', isCapital: false, match: ['East Samalut', 'West Samalut'] },
    { slug: 'matay', nameAr: 'مطاي', kind: 'markaz', isCapital: false, match: ['Mattay'] },
    { slug: 'beni-mazar', nameAr: 'بني مزار', kind: 'markaz', isCapital: false, match: ['Bani Mazar'] },
    { slug: 'maghagha', nameAr: 'مغاغة', kind: 'markaz', isCapital: false, match: ['Maghaghah'] },
    { slug: 'idwa', nameAr: 'العدوة', kind: 'markaz', isCapital: false, match: ['Al Edwah'] },
  ],

  // EG-20 أسيوط: All 12 real centers & cities
  'EG-20': [
    { slug: 'asyut', nameAr: 'أسيوط', kind: 'markaz', isCapital: true, match: ['Kesm First Assiut', 'Kesm Second Assiut', 'Assiut'] },
    { slug: 'new-asyut', nameAr: 'أسيوط الجديدة', kind: 'city', isCapital: false, match: ['New Assiut City'] },
    { slug: 'abu-tig', nameAr: 'أبو تيج', kind: 'markaz', isCapital: false, match: ['Kesm Abu Teag', 'Abu Teag'] },
    { slug: 'ghanayem', nameAr: 'الغنايم', kind: 'markaz', isCapital: false, match: ['Al Ghaneam'] },
    { slug: 'sidfa', nameAr: 'صدفا', kind: 'markaz', isCapital: false, match: ['Sadfa'] },
    { slug: 'manfalut', nameAr: 'منفلوط', kind: 'markaz', isCapital: false, match: ['Manflout'] },
    { slug: 'qusiya', nameAr: 'القوصية', kind: 'markaz', isCapital: false, match: ['Al Qusiyyah'] },
    { slug: 'dayrut', nameAr: 'ديروط', kind: 'markaz', isCapital: false, match: ['Dairout'] },
    { slug: 'abnoub', nameAr: 'أبنوب', kind: 'markaz', isCapital: false, match: ['Abnoub'] },
    { slug: 'al-fath', nameAr: 'الفتح', kind: 'markaz', isCapital: false, match: ['Al Fatah'] },
    { slug: 'sahel-selim', nameAr: 'ساحل سليم', kind: 'markaz', isCapital: false, match: ['Sahel Selim'] },
    { slug: 'badari', nameAr: 'البداري', kind: 'markaz', isCapital: false, match: ['Al Badary'] },
  ],

  // EG-21 سوهاج: All 12 historic marakiz inside authoritative Sohag boundary
  'EG-21': [
    { slug: 'sohag', nameAr: 'سوهاج', kind: 'markaz', isCapital: true, match: ['Fisrt Sohag', 'Second Sohag', 'Sohag'] },
    { slug: 'maragha', nameAr: 'المراغة', kind: 'markaz', isCapital: false, match: ['Al Maraghah'] },
    { slug: 'juhayna', nameAr: 'جهينة', kind: 'markaz', isCapital: false, match: ['Juhaynah'] },
    { slug: 'tahta', nameAr: 'طهطا', kind: 'markaz', isCapital: false, match: ['Kesm Tahta', 'Tahtat'] },
    { slug: 'tama', nameAr: 'طما', kind: 'markaz', isCapital: false, match: ['Tama'] },
    { slug: 'manshah', nameAr: 'المنشاة', kind: 'markaz', isCapital: false, match: ['Al Minshah'] },
    { slug: 'osayrat', nameAr: 'العسيرات', kind: 'markaz', isCapital: false, match: ['Al Osyrat'] },
    { slug: 'girga', nameAr: 'جرجا', kind: 'markaz', isCapital: false, match: ['Gerga City', 'Gerga'] },
    { slug: 'balyana', nameAr: 'البلينا', kind: 'markaz', isCapital: false, match: ['Al Blina'] },
    { slug: 'dar-el-salam', nameAr: 'دار السلام', kind: 'markaz', isCapital: false, match: ['Dar Alsalam'] },
    { slug: 'akhmim', nameAr: 'أخميم', kind: 'markaz', isCapital: false, match: ['Akhmeem'] },
    { slug: 'saqulta', nameAr: 'ساقلتة', kind: 'markaz', isCapital: false, match: ['Saqultah'] },
  ],

  // EG-22 قنا: All 10 official marakiz & cities
  'EG-22': [
    { slug: 'qena', nameAr: 'قنا', kind: 'markaz', isCapital: true, match: ['Kesm Qena', 'Qena'] },
    { slug: 'new-qena', nameAr: 'قنا الجديدة', kind: 'city', isCapital: false, match: ['New Qena City'] },
    { slug: 'dishna', nameAr: 'دشنا', kind: 'markaz', isCapital: false, match: ['Deshna'] },
    { slug: 'waqf', nameAr: 'الوقف', kind: 'markaz', isCapital: false, match: ['Alwakef'] },
    { slug: 'nag-hammadi', nameAr: 'نجع حمادي', kind: 'markaz', isCapital: false, match: ['Nagea Hmady'] },
    { slug: 'farshout', nameAr: 'فرشوط', kind: 'markaz', isCapital: false, match: ['Farashout'] },
    { slug: 'abu-tesht', nameAr: 'أبو تشت', kind: 'markaz', isCapital: false, match: ['Abu Tesht'] },
    { slug: 'qift', nameAr: 'قفط', kind: 'markaz', isCapital: false, match: ['Qeft'] },
    { slug: 'qus', nameAr: 'قوص', kind: 'markaz', isCapital: false, match: ['Quos'] },
    { slug: 'naqada', nameAr: 'نقادة', kind: 'markaz', isCapital: false, match: ['Naqadah'] },
  ],

  // EG-23 الأقصر: All 5 official administrative units in HDX CAPMAS ADM2
  'EG-23': [
    { slug: 'luxor', nameAr: 'الأقصر', kind: 'city', isCapital: true, match: ['Kesm Luxor', 'Luxor'] },
    { slug: 'tiba', nameAr: 'طيبة', kind: 'city', isCapital: false, match: ['Tiba'] },
    { slug: 'qurna', nameAr: 'القرنة', kind: 'markaz', isCapital: false, match: ['Al Qarnah'] },
    { slug: 'armant', nameAr: 'أرمنت', kind: 'markaz', isCapital: false, match: ['Armant'] },
    { slug: 'esna', nameAr: 'إسنا', kind: 'markaz', isCapital: false, match: ['Isna'] },
  ],

  // EG-24 أسوان: All 8 official centers & cities
  'EG-24': [
    { slug: 'aswan', nameAr: 'أسوان', kind: 'markaz', isCapital: true, match: ['Kesm First Aswan', 'Kesm Second Aswan', 'Aswan'] },
    { slug: 'new-aswan', nameAr: 'أسوان الجديدة', kind: 'city', isCapital: false, match: ['New Aswan City'] },
    { slug: 'edfu', nameAr: 'إدفو', kind: 'markaz', isCapital: false, match: ['Idfo'] },
    { slug: 'kom-ombo', nameAr: 'كوم أمبو', kind: 'markaz', isCapital: false, match: ['Kom Aumbo'] },
    { slug: 'nasr-al-nuba', nameAr: 'نصر النوبة', kind: 'markaz', isCapital: false, match: ['Nasr Al Nobah'] },
    { slug: 'daraw', nameAr: 'دراو', kind: 'markaz', isCapital: false, match: ['Draw'] },
    { slug: 'abu-simbel', nameAr: 'أبو سمبل', kind: 'city', isCapital: false, match: ['Abu Simbel'] },
    { slug: 'new-toshka', nameAr: 'توشكى الجديدة', kind: 'city', isCapital: false, match: ['New Toshka City'] },
  ],

  // EG-25 مطروح: All 8 official coastal & oasis cities/centers
  'EG-25': [
    { slug: 'marsa-matrouh', nameAr: 'مرسى مطروح', kind: 'city', isCapital: true, match: ['Marsa Matrouh'] },
    { slug: 'negeila', nameAr: 'النجيلة', kind: 'city', isCapital: false, match: ['El Negeila'] },
    { slug: 'sidi-barrani', nameAr: 'سيدي براني', kind: 'city', isCapital: false, match: ['Sidi Barrani'] },
    { slug: 'salloum', nameAr: 'السلوم', kind: 'city', isCapital: false, match: ['El Salloum'] },
    { slug: 'dabaa', nameAr: 'الضبعة', kind: 'city', isCapital: false, match: ['El Dabaa'] },
    { slug: 'el-alamein', nameAr: 'العلمين', kind: 'city', isCapital: false, match: ['El Alamein', 'Marina El Alamein'] },
    { slug: 'hammam', nameAr: 'الحمام', kind: 'city', isCapital: false, match: ['El Hamam'] },
    { slug: 'siwa', nameAr: 'سيوة', kind: 'markaz', isCapital: false, match: ['Siwa'] },
  ],

  // EG-26 الوادي الجديد: All 5 official marakiz
  'EG-26': [
    { slug: 'kharga', nameAr: 'الخارجة', kind: 'markaz', isCapital: true, match: ['Kharga'] },
    { slug: 'baris', nameAr: 'باريس', kind: 'markaz', isCapital: false, match: ['Baris'] },
    { slug: 'balat', nameAr: 'بلاط', kind: 'markaz', isCapital: false, match: ['Balat'] },
    { slug: 'farafra', nameAr: 'الفرافرة', kind: 'markaz', isCapital: false, match: ['Farafra'] },
    { slug: 'dakhla', nameAr: 'الداخلة', kind: 'markaz', isCapital: false, match: ['Dakhla'] },
  ],

  // EG-27 البحر الأحمر: All 7 official cities, reuniting Halayeb (XHT + 3199) strictly inside Red Sea (22°N)
  'EG-27': [
    { slug: 'hurghada', nameAr: 'الغردقة', kind: 'city', isCapital: true, match: ['First Hurghada', 'Second Hurghada'] },
    { slug: 'ras-ghareb', nameAr: 'رأس غارب', kind: 'city', isCapital: false, match: ['Ras Ghareb'] },
    { slug: 'safaga', nameAr: 'سفاجا', kind: 'city', isCapital: false, match: ['Safaga'] },
    { slug: 'quseir', nameAr: 'القصير', kind: 'city', isCapital: false, match: ['Quseer'] },
    { slug: 'marsa-alam', nameAr: 'مرسى علم', kind: 'city', isCapital: false, match: ['Marsa Alam'] },
    { slug: 'shalateen', nameAr: 'الشلاتين', kind: 'city', isCapital: false, match: ['Shalateen'] },
    { slug: 'halayeb', nameAr: 'حلايب', kind: 'city', isCapital: false, match: ['Halayeb', "Hala'ib Triangle"] },
  ],
};

// Map HDX adm1_name -> authoritative adm1.json governorate ID
const HDX_ADM1_TO_GOV_ID = {
  Alexandria: 'EG-01',
  Beheira: 'EG-02',
  'Kafr El Sheikh': 'EG-03',
  Gharbia: 'EG-04',
  Dakahlia: 'EG-05',
  Damietta: 'EG-06',
  Sharqia: 'EG-07',
  Monufia: 'EG-08',
  'Port Said': 'EG-09',
  Ismailia: 'EG-10',
  Suez: 'EG-11',
  'North Sinia': 'EG-12',
  'North Sinai': 'EG-12',
  'South Sinia': 'EG-13',
  'South Sinai': 'EG-13',
  Cairo: 'EG-14',
  Giza: 'EG-15',
  Qalyubia: 'EG-16',
  Fayoum: 'EG-17',
  'Beni Suef': 'EG-18',
  Minya: 'EG-19',
  Assiut: 'EG-20',
  Sohag: 'EG-21',
  Qena: 'EG-22',
  Luxor: 'EG-23',
  Aswan: 'EG-24',
  Matrouh: 'EG-25',
  'New Valley': 'EG-26',
  'Red Sea': 'EG-27',
  "Hala'ib Triangle": 'EG-27', // Reunited into Red Sea per authoritative adm1.json (22°N)
};

function normalizeName(str) {
  return String(str || '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- Geometry Helpers & Exact Pole-of-Inaccessibility (Polylabel) ----------

function extractPolygons(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

function pointInRing(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygon(px, py, polygon) {
  if (!polygon.length || !pointInRing(px, py, polygon[0])) return false;
  for (let i = 1; i < polygon.length; i++) {
    if (pointInRing(px, py, polygon[i])) return false;
  }
  return true;
}

function pointInGeometry(px, py, geometry) {
  for (const poly of extractPolygons(geometry)) {
    if (pointInPolygon(px, py, poly)) return true;
  }
  return false;
}

function getSegDistSq(px, py, ax, ay, bx, by) {
  let x = ax;
  let y = ay;
  let dx = bx - x;
  let dy = by - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = bx;
      y = by;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  dx = px - x;
  dy = py - y;
  return dx * dx + dy * dy;
}

function pointToPolygonDist(x, y, polygon) {
  let inside = false;
  let minDistSq = Infinity;
  for (let k = 0; k < polygon.length; k++) {
    const ring = polygon[k];
    for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
        inside = !inside;
      }
      const dSq = getSegDistSq(x, y, a[0], a[1], b[0], b[1]);
      if (dSq < minDistSq) minDistSq = dSq;
    }
  }
  return (inside ? 1 : -1) * Math.sqrt(minDistSq);
}

function getCentroidCell(polygon) {
  let area = 0;
  let x = 0;
  let y = 0;
  const points = polygon[0];
  for (let i = 0, len = points.length, j = len - 1; i < len; j = i++) {
    const a = points[i];
    const b = points[j];
    const f = a[0] * b[1] - b[0] * a[1];
    x += (a[0] + b[0]) * f;
    y += (a[1] + b[1]) * f;
    area += f * 3;
  }
  if (area === 0) return makeCell(points[0][0], points[0][1], 0, polygon);
  return makeCell(x / area, y / area, 0, polygon);
}

function makeCell(x, y, h, polygon) {
  const d = pointToPolygonDist(x, y, polygon);
  return { x, y, h, d, max: d + h * Math.SQRT2 };
}

/**
 * Exact Pole of Inaccessibility (Polylabel) for a single GeoJSON Polygon.
 * Returns { lng, lat, distance } guaranteed to lie strictly inside the polygon.
 */
function polylabel(polygon, precision = 0.0005) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const [x, y] of polygon[0]) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const cellSize = Math.min(width, height);
  let h = cellSize / 2;

  if (cellSize === 0) {
    return { lng: minX, lat: minY, distance: 0 };
  }

  // Max-heap by cell.max
  const heap = [];
  const push = (cell) => {
    heap.push(cell);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (heap[parent].max >= heap[idx].max) break;
      const tmp = heap[parent];
      heap[parent] = heap[idx];
      heap[idx] = tmp;
      idx = parent;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let idx = 0;
      const len = heap.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let largest = idx;
        if (left < len && heap[left].max > heap[largest].max) largest = left;
        if (right < len && heap[right].max > heap[largest].max) largest = right;
        if (largest === idx) break;
        const tmp = heap[idx];
        heap[idx] = heap[largest];
        heap[largest] = tmp;
        idx = largest;
      }
    }
    return top;
  };

  for (let x = minX; x < maxX; x += cellSize) {
    for (let y = minY; y < maxY; y += cellSize) {
      push(makeCell(x + h, y + h, h, polygon));
    }
  }

  let bestCell = getCentroidCell(polygon);
  const bboxCell = makeCell(minX + width / 2, minY + height / 2, 0, polygon);
  if (bboxCell.d > bestCell.d) bestCell = bboxCell;

  while (heap.length > 0) {
    const cell = pop();
    if (cell.d > bestCell.d) bestCell = cell;
    if (cell.max - bestCell.d <= precision) continue;

    h = cell.h / 2;
    push(makeCell(cell.x - h, cell.y - h, h, polygon));
    push(makeCell(cell.x + h, cell.y - h, h, polygon));
    push(makeCell(cell.x - h, cell.y + h, h, polygon));
    push(makeCell(cell.x + h, cell.y + h, h, polygon));
  }

  return { lng: bestCell.x, lat: bestCell.y, distance: bestCell.d };
}

/**
 * Computes the best interior pole-of-inaccessibility across a group of ADM2 features
 * (e.g., merged police sections) that ALSO sits strictly inside the authoritative parent adm1 geometry.
 */
function computeBestInteriorPoint(features, parentAdm1Geometry) {
  const allPolygons = [];
  for (const f of features) {
    for (const poly of extractPolygons(f.geometry)) {
      if (poly.length > 0 && poly[0].length >= 4) {
        allPolygons.push(poly);
      }
    }
  }

  if (allPolygons.length === 0) {
    throw new Error('No valid polygons found for ADM2 group');
  }

  // Evaluate polylabel for each constituent polygon; prefer the deepest interior point
  // strictly inside parentAdm1Geometry.
  const candidates = allPolygons.map((poly) => {
    const pt = polylabel(poly, 0.0005);
    const inAdm1 = pointInGeometry(pt.lng, pt.lat, parentAdm1Geometry);
    return { ...pt, inAdm1, poly };
  });

  const insideCandidates = candidates.filter((c) => c.inAdm1);
  if (insideCandidates.length > 0) {
    insideCandidates.sort((a, b) => b.distance - a.distance);
    return {
      lng: Number(insideCandidates[0].lng.toFixed(5)),
      lat: Number(insideCandidates[0].lat.toFixed(5)),
      strictlyInsideAdm1: true,
    };
  }

  // Fallback: sample a grid across the polygon's bbox to find the deepest point inside BOTH ADM2 & ADM1
  candidates.sort((a, b) => b.distance - a.distance);
  let best = null;
  for (const c of candidates) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of c.poly[0]) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const steps = 24;
    for (let ix = 1; ix < steps; ix++) {
      for (let iy = 1; iy < steps; iy++) {
        const px = minX + ((maxX - minX) * ix) / steps;
        const py = minY + ((maxY - minY) * iy) / steps;
        if (!pointInPolygon(px, py, c.poly)) continue;
        if (!pointInGeometry(px, py, parentAdm1Geometry)) continue;
        const d = pointToPolygonDist(px, py, c.poly);
        if (!best || d > best.distance) {
          best = { lng: px, lat: py, distance: d };
        }
      }
    }
  }

  if (best) {
    return {
      lng: Number(best.lng.toFixed(5)),
      lat: Number(best.lat.toFixed(5)),
      strictlyInsideAdm1: true,
    };
  }

  return {
    lng: Number(candidates[0].lng.toFixed(5)),
    lat: Number(candidates[0].lat.toFixed(5)),
    strictlyInsideAdm1: false,
  };
}

// ---------- Reproducible Download & Extraction ----------

async function downloadToFile(url, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(destPath));
}

function extractEntryFromZip(zipPath, entryName, outPath) {
  if (process.platform === 'win32') {
    const psScript = `
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($args[0])
try {
  $entry = $zip.GetEntry($args[1])
  if (-not $entry) { throw "Missing zip entry: $($args[1])" }
  [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $args[2], $true)
} finally {
  $zip.Dispose()
}
`;
    execFileSync('powershell', ['-NoProfile', '-Command', psScript, zipPath, entryName, outPath], {
      stdio: 'inherit',
    });
  } else {
    execFileSync('unzip', ['-o', '-j', zipPath, entryName, '-d', path.dirname(outPath)], {
      stdio: 'inherit',
    });
  }
}

async function ensureRawAdm2Data() {
  fs.mkdirSync(TMP_RAW_DIR, { recursive: true });

  // 1. Primary: HDX COD-AB Egypt ADM2 (CAPMAS-derived)
  if (fs.existsSync(HDX_ADM2_PATH)) {
    return {
      path: HDX_ADM2_PATH,
      sourceName: 'HDX COD-AB Egypt ADM2 (CAPMAS)',
      sourceUrl: 'https://data.humdata.org/dataset/cod-ab-egy',
      resourceUrl:
        'https://data.humdata.org/dataset/b90d81ba-7c7a-4283-9899-827480d80a79/resource/03367e47-700f-4a04-a9e7-9d789c036425/download/egy_admin_boundaries.geojson.zip',
    };
  }

  try {
    console.log('[ADM2] Querying Primary source: HDX COD-AB Egypt API...');
    const pkgRes = await fetch(HDX_PACKAGE_API);
    if (!pkgRes.ok) throw new Error(`HDX API HTTP ${pkgRes.status}`);
    const pkgJson = await pkgRes.json();
    const geojsonResource = pkgJson.result.resources.find(
      (r) => String(r.name).toLowerCase().includes('geojson') && String(r.download_url || r.url).endsWith('.zip'),
    );
    if (!geojsonResource) throw new Error('HDX COD-AB GeoJSON zip resource not found');
    const downloadUrl = geojsonResource.download_url || geojsonResource.url;

    if (!fs.existsSync(HDX_ZIP_PATH)) {
      console.log(`[ADM2] Downloading ${downloadUrl}...`);
      await downloadToFile(downloadUrl, HDX_ZIP_PATH);
    }
    console.log('[ADM2] Extracting egy_admin2.geojson...');
    extractEntryFromZip(HDX_ZIP_PATH, 'egy_admin2.geojson', HDX_ADM2_PATH);

    return {
      path: HDX_ADM2_PATH,
      sourceName: 'HDX COD-AB Egypt ADM2 (CAPMAS)',
      sourceUrl: 'https://data.humdata.org/dataset/cod-ab-egy',
      resourceUrl: downloadUrl,
    };
  } catch (primaryErr) {
    console.warn(`[ADM2] Primary HDX COD-AB failed: ${primaryErr.message}`);
  }

  // 2. Fallback: geoBoundaries Egypt ADM2
  if (fs.existsSync(GB_ADM2_PATH)) {
    return {
      path: GB_ADM2_PATH,
      sourceName: 'geoBoundaries gbOpen EGY ADM2',
      sourceUrl: GEOBOUNDARIES_API,
      resourceUrl: GEOBOUNDARIES_API,
    };
  }

  try {
    console.log('[ADM2] Querying Fallback source: geoBoundaries EGY ADM2...');
    const gbRes = await fetch(GEOBOUNDARIES_API);
    if (!gbRes.ok) throw new Error(`geoBoundaries HTTP ${gbRes.status}`);
    const gbJson = await gbRes.json();
    const gjUrl = gbJson.gjDownloadURL || gbJson.simplifiedGeometryGeoJSON;
    if (!gjUrl) throw new Error('geoBoundaries gjDownloadURL missing');
    console.log(`[ADM2] Downloading ${gjUrl}...`);
    await downloadToFile(gjUrl, GB_ADM2_PATH);
    return {
      path: GB_ADM2_PATH,
      sourceName: 'geoBoundaries gbOpen EGY ADM2',
      sourceUrl: GEOBOUNDARIES_API,
      resourceUrl: gjUrl,
    };
  } catch (fallbackErr) {
    console.error(`[ADM2] Fallback geoBoundaries failed: ${fallbackErr.message}`);
    console.error(
      'STOP: Both HDX COD-AB and geoBoundaries failed. Drop local ADM2 GeoJSON into scripts/.tmp-raw/egy_admin2.geojson and re-run.',
    );
    process.exit(1);
  }
}

function loadVerifiedGovernorates(adm1) {
  let govs = VERIFIED_GOVERNORATES.map((g) => ({ ...g, neighbors: [...g.neighbors] }));

  // If the reference data.json is accessible during this one-time build, reuse & cross-verify its fields
  if (fs.existsSync(OPTIONAL_REF_DATA_PATH)) {
    const refData = JSON.parse(fs.readFileSync(OPTIONAL_REF_DATA_PATH, 'utf8'));
    if (Array.isArray(refData.governorates) && refData.governorates.length === 27) {
      govs = refData.governorates.map((g) => ({
        id: g.id,
        isoCode: g.iso_like_code,
        nameAr: g.name_ar,
        regionId: g.region,
        neighbors: [...g.neighbors],
      }));
    }
  }

  // Cross-verify 1:1 with adm1.json and 100% neighbor symmetry
  const adm1Ids = new Set(adm1.features.map((f) => f.properties.id));
  const govMap = new Map(govs.map((g) => [g.id, g]));
  if (adm1Ids.size !== 27 || govMap.size !== 27) {
    throw new Error(`Expected 27 governorates (adm1=${adm1Ids.size}, meta=${govMap.size})`);
  }
  for (const id of adm1Ids) {
    if (!govMap.has(id)) throw new Error(`Governorate ${id} missing from metadata`);
  }
  for (const g of govs) {
    for (const n of g.neighbors) {
      const peer = govMap.get(n);
      if (!peer || !peer.neighbors.includes(g.id)) {
        throw new Error(`Asymmetric neighbor link: ${g.id} -> ${n}`);
      }
    }
  }

  return govs;
}

async function main() {
  if (!fs.existsSync(ADM1_PATH)) {
    console.error(`STOP: Authoritative adm1.json missing at ${ADM1_PATH}`);
    process.exit(1);
  }

  const adm1 = JSON.parse(fs.readFileSync(ADM1_PATH, 'utf8'));
  const adm1ById = new Map(adm1.features.map((f) => [f.properties.id, f]));
  const govMetaList = loadVerifiedGovernorates(adm1);

  const sourceInfo = await ensureRawAdm2Data();
  const adm2 = JSON.parse(fs.readFileSync(sourceInfo.path, 'utf8'));
  console.log(`[ADM2] Loaded ${adm2.features.length} raw ADM2 features from ${sourceInfo.sourceName}`);

  // Group raw ADM2 features by authoritative adm1.json governorate ID using spatial join + ADM1 attribute
  const featuresByGov = new Map(govMetaList.map((g) => [g.id, []]));
  const notes = [];
  let halayebTriangleReunited = false;

  for (const feature of adm2.features) {
    const rawAdm1 = normalizeName(feature.properties.adm1_name);
    const rawAdm2 = normalizeName(feature.properties.adm2_name || feature.properties.shapeName);
    let govId = HDX_ADM1_TO_GOV_ID[rawAdm1] || null;

    if (rawAdm1 === "Hala'ib Triangle" || feature.properties.adm0_pcode === 'XHT') {
      halayebTriangleReunited = true;
      govId = 'EG-27';
    }

    // Spatial join verification against adm1.json using pole-of-inaccessibility
    const polys = extractPolygons(feature.geometry);
    if (!govId && polys.length > 0) {
      const pt = polylabel(polys[0], 0.002);
      for (const [id, adm1Feature] of adm1ById.entries()) {
        if (pointInGeometry(pt.lng, pt.lat, adm1Feature.geometry)) {
          govId = id;
          break;
        }
      }
    }

    if (!govId || !featuresByGov.has(govId)) {
      throw new Error(`Could not assign ADM2 feature "${rawAdm2}" (adm1="${rawAdm1}") to any governorate`);
    }

    featuresByGov.get(govId).push({
      feature,
      normName: rawAdm2,
    });
  }

  if (halayebTriangleReunited) {
    const msg =
      "HDX COD-AB separated Hala'ib Triangle under adm0_pcode='XHT'; reunited with CAPMAS Halayeb (3199) strictly inside Red Sea (EG-27) per authoritative adm1.json (22°N border).";
    notes.push(msg);
    console.log(`[BORDER AUTHORITY] ${msg}`);
  }

  const outputGovernorates = [];
  let totalCenters = 0;

  for (const govMeta of govMetaList) {
    const specList = GOVERNORATE_UNIT_SPECS[govMeta.id];
    if (!specList || specList.length < 4 || specList.length > 14) {
      throw new Error(`Invalid unit spec count for ${govMeta.id}: ${specList?.length}`);
    }

    const rawList = featuresByGov.get(govMeta.id) || [];
    const parentAdm1Feature = adm1ById.get(govMeta.id);
    const centers = [];
    let capitalId = null;

    for (const unitSpec of specList) {
      if (!unitSpec.nameAr || /[A-Za-z]/.test(unitSpec.nameAr)) {
        throw new Error(`Invalid or Latin Arabic name "${unitSpec.nameAr}" in ${govMeta.id}`);
      }

      const targetNames = new Set(unitSpec.match.map((m) => normalizeName(m).toLowerCase()));
      const matched = rawList.filter((item) => targetNames.has(item.normName.toLowerCase()));

      if (matched.length === 0) {
        throw new Error(
          `No ADM2 feature matched for ${govMeta.id} -> ${unitSpec.nameAr} (expected one of: ${unitSpec.match.join(', ')})`,
        );
      }

      // Compute pole-of-inaccessibility strictly inside authoritative adm1.json polygon
      const pt = computeBestInteriorPoint(
        matched.map((m) => m.feature),
        parentAdm1Feature.geometry,
      );

      if (!pt.strictlyInsideAdm1) {
        throw new Error(
          `Computed coordinate (${pt.lat}, ${pt.lng}) for ${govMeta.id}/${unitSpec.nameAr} fell outside authoritative adm1.json!`,
        );
      }

      const centerId = `${govMeta.id.toLowerCase()}-${unitSpec.slug}`;
      if (unitSpec.isCapital) {
        if (capitalId) throw new Error(`Multiple capitals declared for ${govMeta.id}`);
        capitalId = centerId;
      }

      centers.push({
        id: centerId,
        nameAr: unitSpec.nameAr,
        kind: unitSpec.kind,
        lat: pt.lat,
        lng: pt.lng,
        isCapital: unitSpec.isCapital,
        sourceAdm2Names: Array.from(new Set(matched.map((m) => m.normName))),
      });
    }

    if (!capitalId) {
      throw new Error(`No capital declared for ${govMeta.id}`);
    }

    totalCenters += centers.length;
    outputGovernorates.push({
      id: govMeta.id,
      isoCode: govMeta.isoCode,
      nameAr: govMeta.nameAr,
      regionId: govMeta.regionId,
      capitalId,
      neighbors: govMeta.neighbors,
      centers,
    });
  }

  const output = {
    packId: 'egypt',
    version: '1.0.0',
    metadata: {
      sourceName: sourceInfo.sourceName,
      sourceUrl: sourceInfo.resourceUrl,
      generatedAt: new Date().toISOString(),
      governorateCount: outputGovernorates.length,
      totalCenters,
      notes,
    },
    governorates: outputGovernorates,
  };

  fs.mkdirSync(path.dirname(CENTERS_OUT_PATH), { recursive: true });
  const serialized = JSON.stringify(output, null, 2) + '\n';
  fs.writeFileSync(CENTERS_OUT_PATH, serialized, 'utf8');

  const bytes = Buffer.byteLength(serialized, 'utf8');
  console.log(`\n[SUCCESS] Wrote ${CENTERS_OUT_PATH}`);
  console.log(`  Source:       ${sourceInfo.sourceName}`);
  console.log(`  Resource URL: ${sourceInfo.resourceUrl}`);
  console.log(`  Governorates: ${outputGovernorates.length}`);
  console.log(`  Total Units:  ${totalCenters}`);
  console.log(`  File Size:    ${(bytes / 1024).toFixed(2)} KB (${bytes} bytes)`);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
