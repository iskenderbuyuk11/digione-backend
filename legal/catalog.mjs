// Original Azerbaijani working drafts. Importing this module never publishes them.
export const sources = [
  ["Mülki Məcəllə", "https://frameworks.e-qanun.az/46/f_46944.html"],
  [
    "Elektron ticarət haqqında",
    "https://frameworks.e-qanun.az/10/f_10406.html",
  ],
  [
    "İstehlakçıların hüquqlarının müdafiəsi haqqında",
    "https://frameworks.e-qanun.az/9/f_9479.html",
  ],
  [
    "Fərdi məlumatlar haqqında",
    "https://frameworks.e-qanun.az/19/c_f_19675.html",
  ],
  ["Reklam haqqında", "https://e-qanun.az/framework/30348"],
  [
    "Elektron imza və elektron sənəd haqqında",
    "https://frameworks.e-qanun.az/5/f_5916.html",
  ],
  [
    "Müəlliflik hüququ və əlaqəli hüquqlar haqqında",
    "https://frameworks.e-qanun.az/4/f_4167.html",
  ],
  [
    "Ödəniş xidmətləri və ödəniş sistemləri haqqında",
    "https://uploads.cbar.az/assets/9978c9109b2193d28746e54d3.pdf",
  ],
  ["Lotereyalar haqqında", "https://frameworks.e-qanun.az/5/f_5915.html"],
  [
    "Stimullaşdırıcı lotereyaların təşkili və keçirilməsi Qaydası",
    "https://frameworks.e-qanun.az/41/ha_41965.html",
  ],
].map(([title, url]) => ({
  title,
  url,
  checkedAt: "2026-12-06",
  note: "Rəsmi mənbə; dərcdən əvvəl aktual konsolidasiya və dəyişikliklər hüquqşünas tərəfindən yenidən yoxlanılmalıdır.",
}));
export const categories = [
  "Ümumi qaydalar",
  "Müqavilələr",
  "Məxfilik və təhlükəsizlik",
  "Ödəniş və sifarişlər",
  "Bonuslar və kampaniyalar",
  "Yayımçı qaydaları",
  "Canlı dəstək",
];
// slug, title, category, contract, summary, four specific sections [heading, body].
const rows = [
  [
    "terms",
    "İstifadə şərtləri",
    0,
    1,
    "Platformadan istifadə, sifarişlər və tərəflərin əsas hüquqları.",
    [
      "Əhatə dairəsi",
      "Digione rəqəmsal məhsulların təqdim edildiyi elektron ticarət platformasıdır. Məhsul kartı, sifarişin yekun xülasəsi və qəbul edilmiş satış müqaviləsi konkret əməliyyatın predmetini müəyyən edir. Platformaya baxmaq ödənişli xidmət sifariş etmək və ya marketinq razılığı vermək demək deyil.",
    ],
    [
      "İstifadə və məhdudiyyətlər",
      "İstifadəçi hesab məlumatlarını düzgün saxlayır, digər şəxsin hesabına icazəsiz giriş etmir və məhsulları qanunla, oyunun qaydaları ilə uyğun istifadə edir. Təhlükəsizlik müdaxiləsi, saxta ödəniş və üçüncü şəxsin məlumatlarından qanunsuz istifadə qadağandır. Digione şübhəli fəaliyyət zamanı səbəbə uyğun, mütənasib tədbir seçir.",
    ],
    [
      "Sifariş və xidmətin keyfiyyəti",
      "Qiymət, valyuta, məhsulun regionu, aktivləşdirmə tələbləri və çatdırılma üsulu ödənişdən əvvəl açıqlanır. Təsdiqdən sonra satıcı sifarişi razılaşdırılmış qaydada icra edir. Texniki nasazlıq və ya təchizatçı problemi alıcının qanuni tələblərini aradan qaldırmır.",
    ],
    [
      "Dəyişikliklər və xitam",
      "Əhəmiyyətli yeniliklər ayrıca versiya və dəyişiklik xülasəsi ilə bildirilir. Yeni şərtlər əvvəlki sifarişlərə geriyə tətbiq edilmir. Razılaşmayan istifadəçi yeni əməliyyatlardan imtina edə, hesabın bağlanmasını və məlumat hüquqlarının icrasını tələb edə bilər; mövcud sifariş və geri ödəniş tələbləri saxlanılır.",
    ],
  ],
  [
    "registration-agreement",
    "İstifadəçi qeydiyyat müqaviləsi",
    1,
    1,
    "Hesabın yaradılması, müqavilə təsdiqi və hesabın idarə olunması.",
    [
      "Tərəflər və hesab",
      "Müqavilə təsdiqlənmiş rekvizitlərdə göstərilən platforma operatoru ilə hesab yaradan şəxs arasında bağlanır. Yaş və fəaliyyət qabiliyyəti ilə bağlı qanuni tələblər tətbiq edilir. Zəruri olduqda qanuni nümayəndənin iştirakı ayrıca təmin edilməlidir; sadə checkbox bu tələbi əvəz etmir.",
    ],
    [
      "Qeydiyyat məlumatları",
      "Ad, əlaqə ünvanı və tələb olunan digər məlumatlar hesabın yaradılması, təhlükəsizliyi və sifarişlərin icrası üçün təqdim olunur. İstifadəçi özünə aid və işlək əlaqə vasitəsi göstərir. Digione əlavə sənədləri yalnız müəyyən edilmiş məqsəd, zərurət və hüquqi əsas olduqda tələb edir.",
    ],
    [
      "Qəbulun sübutu",
      "Məcburi sənədlərin seçilməmiş təsdiq xanaları istifadəçi tərəfindən ayrıca işarələnir. Sistem qəbul edilən sənədin versiyasını, mətn hashini, vaxtı və konteksti saxlayır. Bu texniki sübut mexanizmi gücləndirilmiş elektron imza kimi təqdim edilmir. Məxfiliklə tanışlıq bütün emal məqsədlərinə qeyri-məhdud razılıq deyil.",
    ],
    [
      "Hesabdan çıxış və bağlanma",
      "İstifadəçi sessiyanı bitirə, məlumatlarını yeniləyə və hesabın bağlanması üçün müraciət edə bilər. Hesabın bağlanması ödənilməmiş sifarişlərin, qaytarılmalı məbləğin və qanuni saxlama öhdəliklərinin ayrıca araşdırılmasına mane olmur. Reklam məktublarına razılıq verməmək qeydiyyata maneə yaratmır.",
    ],
  ],
  [
    "sales-agreement",
    "Elektron ticarət və məsafədən satış müqaviləsi",
    1,
    1,
    "Rəqəmsal məhsulun sifarişi, ödənişi, icrası və qanuni müdafiə vasitələri.",
    [
      "Müqavilənin predmeti",
      "Satıcı sifarişdə dəqiq göstərilən rəqəmsal kodu, oyun balansını və ya digər rəqəmsal məhsulu razılaşdırılmış miqdar, region və hesaba təqdim etməyi, alıcı açıqlanan yekun qiyməti ödəməyi öhdəsinə götürür. Satıcının kimliyi və əlaqə məlumatları sifarişdən əvvəl əlçatan olmalıdır.",
    ],
    [
      "Yekun təsdiq",
      "Alıcı məhsulu, oyunçu ID-sini, regionu, miqdarı, endirimi, vergilər və əlavə xərclər daxil yekun qiyməti yoxlayır. Ödəniş öhdəliyi aydın göstərilən təsdiqlə yaranır. Texniki qəbul bildirişi ödənişin faktiki daxil olmasının ayrıca yoxlanılmasını əvəz etmir. Sifariş xülasəsi və qəbul edilmiş versiyalar saxlanılan formatda təqdim olunur.",
    ],
    [
      "İcra və uyğunsuzluq",
      "Çatdırılma müddəti və üsulu konkret məhsul üzrə açıqlanır. Satıcı düzgün məhsulun düzgün alıcıya təqdim edilməsinə görə öz öhdəliklərini yerinə yetirir. Məhsul işləmədikdə, səhv çatdırıldıqda və ya sifariş icra edilmədikdə alıcının düzəliş, əvəzləmə, ləğv və geri ödəniş kimi tətbiq olunan qanuni tələbləri araşdırılır.",
    ],
    [
      "İmtina və xüsusi razılıqlar",
      "Qanunla nəzərdə tutulan imtina hüququ, onun müddəti və rəqəmsal icra ilə bağlı mümkün istisnalar konkret məhsul və qüvvədə olan qanun üzrə hüquqi yoxlamadan sonra açıqlanmalıdır. Erkən icra üçün qanuni xüsusi razılıq tələb edilirsə, ayrıca, aydın məqsədli təsdiq alınır. Ümumi satış təsdiqi istehlakçının bütün geri ödəniş hüquqlarından imtinası sayılmır.",
    ],
  ],
  [
    "buyer-seller-rights",
    "Alıcı və satıcının hüquq və öhdəlikləri",
    0,
    0,
    "Düzgün məlumat, keyfiyyətli icra və ədalətli qarşılıqlı öhdəliklər.",
    [
      "Alıcının məlumat hüququ",
      "Alıcı satıcının rekvizitlərini, məhsulun mahiyyətini, istifadə məhdudiyyətlərini, yekun qiyməti və şikayət yollarını ödənişdən əvvəl öyrənə bilər. Məlumat natamam olduqda əlavə izah tələb etmək mümkündür. Reklam məzmunu məhsulun vacib məhdudiyyətlərini gizlətməməlidir.",
    ],
    [
      "Satıcının icra öhdəliyi",
      "Satıcı sifarişi razılaşdırılan şərtlərlə icra edir, ödəniş və çatdırılma qeydlərini saxlayır və nasazlıqlar barədə vaxtında məlumat verir. Təchizatçı ilə daxili münasibətlər alıcıya qarşı qanuni məsuliyyəti avtomatik istisna etmir. Satıcı qanuni və mütənasib təhlükəsizlik yoxlaması tələb edə bilər.",
    ],
    [
      "Alıcının əməkdaşlığı",
      "Alıcı sifariş üçün zəruri hesab məlumatlarını dəqiq daxil edir, aldığı kodu qoruyur və problemin araşdırılması üçün mövcud sübutları təqdim edir. Parol, kartın təhlükəsizlik kodu və birdəfəlik bank kodları dəstək operatoruna verilməməlidir.",
    ],
    [
      "Məsuliyyətin qiymətləndirilməsi",
      "Zərər, səbəb əlaqəsi, tərəflərin davranışı və qarşısı alına bilən risklər fərdi araşdırılır. İstifadəçi səhvi ilə satıcı və ya inteqrasiya səhvi fərqləndirilir. Məcburi qanun normalarına zidd məsuliyyət azadolması tətbiq edilmir.",
    ],
  ],
  [
    "service-terms",
    "Xidmət göstərilməsi şərtləri",
    0,
    0,
    "Platformanın əlçatanlığı, texniki xidmət və xidmət dəstəyi.",
    [
      "Xidmətin tərkibi",
      "Hesab, sifariş tarixçəsi, rəqəmsal çatdırılma, bonuslar və dəstək yalnız faktiki aktiv funksiyalar çərçivəsində təqdim olunur. Ayrı xidmətlərin xüsusi şərtləri əməliyyatdan əvvəl göstərilir. Göstərilməyən imkan və nəticəyə zəmanət verildiyi ehtimal edilmir.",
    ],
    [
      "Texniki fasilələr",
      "Planlı işlər mümkün olduqda əvvəlcədən elan edilir. Gözlənilməz fasilə zamanı qəbul edilmiş sifarişlərin vəziyyəti qorunur, təkrar ödənişin qarşısı alınır və icra bərpa olunur. Fasilə alıcının icra edilməyən xidmət üzrə qanuni tələblərini dayandırmır.",
    ],
    [
      "Üçüncü tərəf asılılığı",
      "Oyun serveri, ödəniş provayderi və e-poçt xidmətində problem yaranarsa təsirlənən funksiyalar barədə istifadəçiyə aydın məlumat verilir. Təchizatçıya keçid lazım olduqda yalnız zəruri məlumat paylaşılır. İstifadəçi üçün məcburi olmayan yeni üçüncü tərəf xidməti səssiz aktivləşdirilmir.",
    ],
    [
      "Müraciət və bərpa",
      "Sifariş nömrəsi və xətanın vaxtı ilə dəstəyə müraciət etmək mümkündür. Problemin statusu və mümkün həll yolu bildirilir. Xidmətin dayandırılması və bərpası üzrə qərarlar səbəb, təsir və qanuni öhdəliklər nəzərə alınmaqla verilir.",
    ],
  ],
  [
    "account-security",
    "Hesab təhlükəsizliyi qaydaları",
    2,
    0,
    "Şifrələr, sessiyalar, şübhəli girişlər və təhlükəsizlik bildirişləri.",
    [
      "İstifadəçinin tədbirləri",
      "Unikal güclü şifrə istifadə edin, paylaşılmış cihazdan çıxdıqda sessiyanı bağlayın və rəsmi domeni yoxlayın. Hesab və e-poçt girişini başqasına verməyin. Digione adından şifrə və bank təsdiq kodu istəyən mesajlara məlumat göndərməyin.",
    ],
    [
      "Platformanın tədbirləri",
      "Şifrələr açıq mətnlə saxlanılmır; sessiya nişanları və həssas məlumatlar uyğun texniki vasitələrlə qorunur. Giriş cəhdlərinə limit, giriş nəzarəti və təhlükəsizlik hadisələrinin monitorinqi tətbiq olunur. Texniki təhlükəsizlik mütləq risksizlik vədi kimi təqdim edilmir.",
    ],
    [
      "Hadisənin bildirilməsi",
      "İcazəsiz giriş ehtimalında şifrəni yeniləyin və hesab əlaqəsi ilə dəstəyə bildirin. Digione sessiyaları məhdudlaşdıra və şəxsiyyətin zəruri yoxlamasını istəyə bilər. Yoxlama üçün toplanan məlumat təhlükəsizlik məqsədi ilə məhdudlaşdırılır.",
    ],
    [
      "Araşdırma və bərpa",
      "Mübahisəli əməliyyatlar server qeydləri və ödəniş sübutları ilə araşdırılır. Hesabın bərpası üçün zəruri olmayan sənəd və məlumat tələb edilmir. İstifadəçinin ehtiyatsızlığı avtomatik olaraq hər bir zərərə görə qeyri-məhdud məsuliyyət yaratmır.",
    ],
  ],
  [
    "account-restrictions",
    "Hesabın məhdudlaşdırılması və bağlanması qaydaları",
    0,
    0,
    "Mütənasib məhdudiyyət, səbəblərin bildirilməsi və etiraz imkanı.",
    [
      "Əsaslar",
      "İcazəsiz giriş, əsaslandırılmış ödəniş riski, təkrar qayda pozuntusu və ya qanuni tələb olduqda hesabın müəyyən funksiyaları müvəqqəti məhdudlaşdırıla bilər. Sadəcə şikayət yazmaq, marketinqdən imtina və ya məlumat hüququndan istifadə məhdudlaşdırma əsası deyil.",
    ],
    [
      "Mütənasib tədbirlər",
      "Mümkün olduqda xəbərdarlıq və düzəliş imkanı verilir. Təcili təhlükə olduqda əvvəlcədən xəbərdarlıq edilmədən yalnız riskə uyğun məhdudiyyət tətbiq edilir. Qərar, qanunla açıqlanması qadağan olmayan səbəb və etiraz yolu istifadəçiyə bildirilir.",
    ],
    [
      "Balans və sifarişlər",
      "Məhdudiyyət mövcud sifariş, geri ödəniş və həqiqi pul balansı barədə tələblərin ayrıca araşdırılmasına mane olmur. Pul və bonus fərqləndirilir; bütün vəsaitin avtomatik müsadirəsi tətbiq edilmir. İstifadəçiyə hüquqi sənədlərə və məlumat müraciətlərinə çıxış saxlanılır.",
    ],
    [
      "Bağlanma və etiraz",
      "İstifadəçi hesabı bağlamaq üçün müraciət edə bilər. Açıq öhdəliklər hesablanır, saxlanılmalı məlumatlar və səbəblər açıqlanır. Məhdudiyyətə etiraz ilkin qərarı yenidən qiymətləndirməyə imkan verən dəstək proseduru ilə qəbul olunur.",
    ],
  ],
  [
    "dispute-resolution",
    "Mübahisələrin həlli qaydaları",
    0,
    0,
    "Şikayətlərin daxili araşdırılması və qanuni müdafiə yolları.",
    [
      "Müraciət",
      "Şikayət zamanı sifariş və ya əməliyyat nömrəsini, hadisənin tarixini və tələb olunan həlli göstərin. Şəxsi şifrə və tam kart məlumatını göndərməyin. Müraciət qeydə alınır və izləmə nömrəsi verilir; əlaqə kanalları təsdiqlənmiş şirkət rekvizitlərində göstərilir.",
    ],
    [
      "Araşdırma",
      "Əlaqəli ödəniş, çatdırılma və hesab qeydləri yoxlanılır. Əlavə məlumat yalnız zəruri olduqda soruşulur. Cavablandırma müddəti məsələnin növü və tətbiq olunan qanuni müddət əsasında müəyyən edilir; daxili prosedur qanuni müddəti uzatmaq üçün istifadə edilmir.",
    ],
    [
      "Həll yolları",
      "Tərəflər düzəliş, yenidən icra, əvəzləmə, geri ödəniş və digər qanuni həlləri müzakirə edə bilər. Razılaşma aydın mətnlə təsdiqlənir. İstifadəçinin susması bütün tələblərdən imtina kimi qəbul edilmir.",
    ],
    [
      "Xarici müdafiə",
      "Daxili şikayət qaydası istifadəçinin səlahiyyətli dövlət orqanına, məhkəməyə və qanunla nəzərdə tutulan digər müdafiə vasitələrinə müraciətini aradan qaldırmır. Tətbiq olunan Azərbaycan qanunvericiliyinin məcburi aidiyyət və istehlakçı müdafiəsi normaları saxlanılır.",
    ],
  ],
  [
    "privacy",
    "Məxfilik siyasəti",
    2,
    0,
    "Hansı məlumatların nə üçün emal olunduğu və istifadəçinin hüquqları.",
    [
      "Məlumat kateqoriyaları",
      "Hesabın adı, e-poçtu, telefon nömrəsi, sifariş və oyunçu ID-si, ödənişin statusu, qəbul sübutları və dəstək yazışmaları faktiki funksiyalara uyğun emal olunur. Tam bank kartı rekvizitləri platformanın dəstək çatında toplanmamalıdır. Google girişi zamanı yalnız soruşulmuş profil identifikatorları alınır.",
    ],
    [
      "Məqsədlər və əsaslar",
      "Hesab, müqavilə icrası, təhlükəsizlik, mühasibat və müraciətlərin həlli fərqli məqsədlərdir. Hər məqsəd üçün tətbiq olunan hüquqi əsas və zəruri məlumat həcmi ayrıca sənədləşdirilməlidir. Siyasətlə tanışlıq marketinqə, qeyri-zəruri izləməyə və AI təliminə ümumi razılıq yaratmır.",
    ],
    [
      "Alıcılar və ötürmə",
      "Hostinq, e-poçt, ödəniş, oyun və AI təchizatçıları yalnız təsdiqlənmiş emal reyestrində göstərilən funksiyalar üzrə məlumat ala bilər. Faktiki xidmət adı, ölkə, məlumat kateqoriyası, saxlanma və sərhədlərarası ötürmə təminatları dərcdən əvvəl reyestrdə doldurulmalıdır. Qeyri-müəyyən bütün tərəflərlə paylaşım icazəsi verilmir.",
    ],
    [
      "Hüquqlar və əlaqə",
      "İstifadəçi məlumatları barədə məlumat alma, əldə etmə, dəqiqləşdirmə və tətbiq olunan hallarda silinmə, etiraz və razılığın geri götürülməsi üçün profilindən müraciət edə bilər. Şəxsiyyət mütənasib yoxlanılır. Qanuni saxlamanın tələb etdiyi qeydlər üzrə məhdudiyyət səbəbi və hüquqi əsas izah edilir; marketinqdən imtina xidmətə çıxışı ləğv etmir.",
    ],
  ],
  [
    "data-processing",
    "Fərdi məlumatların emalı qaydaları",
    2,
    0,
    "Məqsədə uyğunluq, hüquqi əsas, giriş nəzarəti və ayrıca razılıqlar.",
    [
      "Emalın təşkili",
      "Operator hər məlumat axını üçün məqsəd, məlumat kateqoriyası, subyektlər, alıcılar, əsas və saxlama meyarını reyestrdə müəyyən edir. Yeni məqsəd mövcud məqsədlə uyğunluğu və ayrıca əsas baxımından yoxlanılır. Məlumatı gələcəkdə lazım ola bilər deyə qeyri-məhdud toplamaq nəzərdə tutulmur.",
    ],
    [
      "Razılığın ayrılması",
      "Qanunla razılıq tələb olunan emal üçün məqsəd və geri götürmə yolu göstərilən ayrıca seçim təqdim edilir. Müqavilənin icrası üçün zəruri emal haqqında məlumatlandırma marketinq razılığından ayrılır. Seçimlər əvvəlcədən işarələnmir və məcburi olmayan razılıq xidmətin şərti edilmir.",
    ],
    [
      "Düzgünlük və təhlükəsizlik",
      "Məlumatı yalnız işi üçün ehtiyacı olan əməkdaş görür. Dəyişiklik və girişlər uyğun qaydada qeyd olunur. Həssas məlumatın ixracı və təchizatçıya ötürülməsi təsdiqlənmiş prosedurla aparılır. Səhv məlumatın düzəlişi əlaqəli xidmətlərə çatdırılmalıdır.",
    ],
    [
      "Hüquqi qiymətləndirmə",
      "Fərdi məlumat sisteminin qeydiyyatı, təhlükəsizlik və sərhədlərarası ötürmə tələblərinin tətbiqi hüquqşünas tərəfindən faktiki arxitekturaya əsasən yoxlanılır. Bu mətn qeydiyyat və ya icazənin artıq əldə edildiyinə dair təsdiq deyil. Razılıq və bildiriş qeydləri hesabın digər məlumatlarından ayrılan audit məqsədi daşıyır.",
    ],
  ],
  [
    "cookie-policy",
    "Cookie siyasəti",
    2,
    0,
    "Zəruri, funksional, analitik və marketinq seçimləri.",
    [
      "Zəruri kateqoriya",
      "Giriş sessiyası, CSRF təhlükəsizliyi, sorğu limitləri, istifadəçinin istədiyi səbət əməliyyatı və cookie seçiminin saxlanması kimi texniki vasitələr xidmətin işləməsi üçün istifadə olunur. Bu kateqoriya reklam profili yaratmaq üçün istifadə edilmir. Faktiki cookie adları və müddətləri texniki inventarda saxlanılır.",
    ],
    [
      "Könüllü kateqoriyalar",
      "Funksional seçimlər fərdiləşdirilmiş görünüşü, analitik seçimlər istifadə statistikasını, marketinq seçimləri isə reklam ölçməsini əhatə edə bilər. Bu kateqoriyalar razılıq olmadan işə salınmır. Hazırda qoşulmayan xidmət siyahıda işləyirmiş kimi göstərilmir.",
    ],
    [
      "Seçimin idarə edilməsi",
      "İlk girişdə bütün seçimləri qəbul etmək, yalnız zərurilərlə davam etmək və fərdiləşdirmək eyni dərəcədə əlçatan olur. İstifadəçi footer və profil vasitəsilə seçimini dəyişə və razılığı geri götürə bilər. Geri götürmə gələcək könüllü emalı dayandırır; əvvəlki qanuni emalı geriyə qanunsuz etmir.",
    ],
    [
      "Dəyişikliklər və inventar",
      "Yeni məqsəd və ya mühüm təchizatçı dəyişikliyi olduqda seçim versiyası yenilənir və yenidən seçim tələb olunur. İnventar ad, domen, məqsəd, kateqoriya və texniki müddəti göstərir. Brauzerdə bütün cookie-lərin silinməsi giriş və səbət kimi funksiyaları da dayandıra bilər.",
    ],
  ],
  [
    "retention-policy",
    "Məlumatların saxlanılması və silinməsi qaydaları",
    2,
    0,
    "Məqsədə və qanuni öhdəliyə əsaslanan saxlanma və silinmə proseduru.",
    [
      "Saxlanma cədvəli",
      "Hesab məlumatları, sifariş və mühasibat sübutları, hüquqi qəbul qeydləri, təhlükəsizlik jurnalları və çatlar fərqli kateqoriyalardır. Hər biri üçün təsdiqlənmiş cədvəldə müddət və ya obyektiv sonlanma meyarı, hüquqi əsas, məsul şəxs və silinmə üsulu göstərilməlidir. Təsdiqlənməmiş müddət qanuni tələb kimi təqdim edilmir.",
    ],
    [
      "Hesabın bağlanması",
      "Hesabın silinməsi tələbi qəbul edildikdə açıq sifarişlər, qanuni öhdəliklər və mübahisələr ayrıca yoxlanılır. Məcburi saxlanılan məlumat istifadə və marketinq üçün açıq saxlanmır; məqsədə uyğun məhdudlaşdırılır. İstifadəçiyə nə saxlanıldığı və səbəbi bildirilir.",
    ],
    [
      "Silinmə və ehtiyat nüsxələr",
      "Əsas sistemdə silinmə və ya geri qaytarılmayan anonimləşdirmə tətbiq olunur. Ehtiyat nüsxələri təsdiqlənmiş dövr üzrə dövriyyədən çıxır; bərpa zamanı silinmə göstərişləri yenidən tətbiq edilir. Əməkdaşın sadə redaktəsi ilə hüquqi sübutların səssiz dəyişdirilməsi mümkün olmamalıdır.",
    ],
    [
      "Saxlamanın dayandırılması",
      "Məhkəmə və ya qanuni araşdırma ilə bağlı zəruri qeydlərə məhdud hüquqi saxlama tətbiq edilə bilər. Qərarın əsası, əhatəsi və bitməsi audit olunur. Audit qeydlərinin dəyişməzliyi bütün məlumatların əbədi saxlanması üçün hüquqi əsas deyil.",
    ],
  ],
  [
    "third-party-services",
    "Üçüncü tərəf xidmətlərindən istifadə qaydaları",
    2,
    0,
    "Hostinq, ödəniş, autentifikasiya və AI təchizatçıları ilə məlumat axınları.",
    [
      "Xidmətin seçilməsi",
      "Təchizatçı işə salınmazdan əvvəl müqavilə, təhlükəsizlik, məqsəd, alt-emalçılar, yerləşmə ölkəsi və silinmə şərtləri qiymətləndirilir. Reyestr faktiki aktiv xidmətləri göstərməlidir. Brendin adının saytda görünməsi həmin tərəfə bütün istifadəçi məlumatlarının verilməsi demək deyil.",
    ],
    [
      "Məlumatın minimumlaşdırılması",
      "Ödəniş provayderinə əməliyyat üçün zəruri məlumat, oyun təchizatçısına məhsul və lazımi oyunçu identifikatoru göndərilir. Dəstək və AI xidmətinə kart təhlükəsizlik kodu, şifrə və lazımsız şəxsiyyət sənədi göndərilməməlidir.",
    ],
    [
      "Müstəqil operator və emalçı",
      "Hər təchizatçının emalçı və ya müstəqil operator rolu müqaviləyə və faktiki fəaliyyətə görə müəyyən edilir. İstifadəçiyə aid ayrıca üçüncü tərəf şərtləri lazım olduqda keçidlə təqdim edilir. Bu şərtlər Digione-nin öz öhdəliklərini avtomatik ləğv etmir.",
    ],
    [
      "Dəyişiklik və ötürmə",
      "Yeni alıcı və sərhədlərarası ötürmə barədə məlumatlandırma və tələb olunan hüquqi təminatlar əvvəlcədən qiymətləndirilir. Müqavilə bitdikdə məlumatın qaytarılması və ya silinməsi sənədləşdirilir. Qeyri-zəruri xidmətə razılıq sonradan geri götürülə bilər.",
    ],
  ],
  [
    "google-oauth-policy",
    "Google OAuth autentifikasiya siyasəti",
    2,
    0,
    "Google vasitəsilə təhlükəsiz giriş, hesab əlaqəsi və icazələr.",
    [
      "Soruşulan məlumatlar",
      "Google ilə giriş istifadəçinin başladığı OAuth axınıdır. Platforma açıq identifikator, e-poçt və profil məlumatları üçün nəzərdə tutulan giriş sahələrini soruşur. Poçt qutusunu oxumaq və ya istifadəçi adından məktub göndərmək bu girişin hissəsi deyil. Google şifrəsi Digione-yə təqdim edilmir.",
    ],
    [
      "Hesabın əlaqələndirilməsi",
      "E-poçt uyğunluğu təkbaşına mövcud hesabın ələ keçirilməsinə imkan verməməlidir. Mövcud hesabla əlaqələndirmə üçün uyğun təhlükəsiz təsdiq tələb oluna bilər. State, nonce və birdəfəlik kod yoxlamaları giriş axınının bütövlüyünü qoruyur.",
    ],
    [
      "Müqavilə təsdiqi",
      "Google düyməsinə klik müqavilə və reklam razılığı hesab edilmir. Yeni hesab və ya yenilənmiş məcburi müqavilə varsa sənəd versiyalarının ayrıca qəbulu tələb olunur. Qəbul tamamlanana qədər yalnız hüquqi sənədlər, çıxış və məlumat hüquqları üçün məhdud giriş verilə bilər.",
    ],
    [
      "İcazənin ləğvi",
      "İstifadəçi Google hesabında tətbiq icazəsini ləğv edə və Digione-də məlumat hüququ üzrə müraciət yarada bilər. İcazənin Google-da ləğvi mövcud sifariş və qanuni saxlama qeydlərinin avtomatik silinməsi demək deyil. Alternativ giriş üsulu hesab təhlükəsizliyi yoxlanılmaqla təmin edilir.",
    ],
  ],
  [
    "email-notification-policy",
    "Elektron poçt və bildiriş siyasəti",
    2,
    0,
    "Xidmət və hüquqi məktubların könüllü reklamdan ayrılması.",
    [
      "Xidmət məktubları",
      "Hesab təsdiqi, şifrə bərpası, sifariş və ödəniş statusu, təhlükəsizlik hadisəsi və hüquqi dəyişiklik barədə zəruri bildirişlər xidmət və hüquqi məqsədlərə aiddir. Bu məktublara aid məlumat yalnız həmin məqsədlə işlənir və reklam razılığına bağlanmır.",
    ],
    [
      "Marketinq seçimi",
      "Kampaniya, endirim və yenilik məktubları ayrıca könüllü seçimlə idarə olunur. Xanalar əvvəlcədən işarələnmir. İstifadəçi profilindən razılığı geri götürdükdə gələcək reklam göndərişləri dayandırılmalıdır; bu seçim sifariş bildirişlərini ləğv etmir.",
    ],
    [
      "Məktubun məzmunu",
      "Göndərici və məktubun məqsədi aydın göstərilir. Hüquqi dəyişiklik məktubu sənəd adı, versiya, dəyişiklik xülasəsi, qüvvəyə minmə vaxtı və oxuma keçidini ehtiva edir. Şifrə, tam kart məlumatı və məxfi widget tokeni ümumi məktub mətninə daxil edilmir.",
    ],
    [
      "Çatdırılma və qeydlər",
      "E-poçt təchizatçısı üzrə göndərilmə statusu qeydə alınır. Texniki göndərişin uğurlu olması istifadəçinin sənədi qəbul etdiyini sübut etmir. Müqavilə qəbulu ayrıca versiya və hash ilə aparılır. Yanlış ünvanı düzəltmək və bildiriş problemi barədə dəstəyə yazmaq mümkündür.",
    ],
  ],
  [
    "payment-terms",
    "Ödəniş şərtləri",
    3,
    1,
    "Qiymət, ödənişin təsdiqi, təhlükəsizlik və təkrar tutulmalar.",
    [
      "Ödənişdən əvvəl",
      "Məhsul, miqdar, valyuta və bütün açıqlanmalı xərclərlə yekun məbləğ təsdiqdən əvvəl göstərilir. Bank və ya provayderin əlavə haqqı varsa onun kim tərəfindən tətbiq edildiyi aydın izah olunur. Səssiz əlavə xidmət və haqq əlavə edilmir.",
    ],
    [
      "Təsdiq və sifariş statusu",
      "Brauzerin uğur səhifəsi ödənişin yeganə sübutu deyil. Server provayderin təsdiqini və məbləğin sifarişlə uyğunluğunu yoxlayır. Eyni əməliyyat açarı ilə təkrar sorğu əlavə sifariş və ya ikiqat tutulma yaratmamalıdır.",
    ],
    [
      "Təhlükəsizlik",
      "Ödəniş üçün yalnız rəsmi interfeysdən istifadə edin. Kartın təhlükəsizlik kodunu, şifrəsini və bank təsdiqini operatora göndərməyin. Şübhəli əməliyyat zamanı yoxlama məbləğ, risk və qanuni əsasla mütənasib aparılır; istifadəçiyə mümkün məhdudiyyət izah edilir.",
    ],
    [
      "Düzəliş və etiraz",
      "Təkrar tutulma, yanlış məbləğ və ödənilib icra olunmayan sifariş üzrə araşdırma tələb edilə bilər. Ödəniş mübahisəsi açıq olduğu müddətdə eyni məbləğin iki dəfə qaytarılmaması üçün statuslar uzlaşdırılır. Banka müraciət etmək hüququ məhdudlaşdırılmır.",
    ],
  ],
  [
    "topup-rules",
    "Balans artırma qaydaları",
    3,
    1,
    "Balans mədaxili, təsdiq və uğursuz əməliyyatların araşdırılması.",
    [
      "Məbləğin seçilməsi",
      "Artırılacaq pul məbləği bonus xallarından ayrı göstərilir. Minimum, maksimum və komissiya yalnız faktiki tətbiq edilən parametr üzrə əvvəlcədən açıqlanır. Demo balans və sınaq əməliyyatları real pul kimi təqdim edilmir.",
    ],
    [
      "Mədaxilin təsdiqi",
      "Balans yalnız etibarlı server təsdiqindən sonra artırılır. Provayderin gecikməsi zamanı əməliyyat gözləmədə göstərilir; istifadəçi əlavə ödəniş etməzdən əvvəl statusu yoxlaya bilər. Eyni ödəniş istinadı ilə ikinci mədaxil yaradılmır.",
    ],
    [
      "Uğursuzluq və geri ödəniş",
      "Pul tutulub balans artmadıqda əməliyyat nömrəsi ilə araşdırma aparılır. Artıq və ya səhv mədaxil və geri ödəniş tələbi faktiki vəziyyətə və qanuna əsasən həll edilir. Bütün balans mədaxillərinin qeyd-şərtsiz geri qaytarılmaması kimi ümumi müddəa tətbiq edilmir.",
    ],
    [
      "Hüquqi təsnifat",
      "Balansın faktiki funksiyası, geri çıxarılma və köçürmə imkanları ödəniş xidmətləri qanunvericiliyi üzrə ayrıca yoxlanılmalıdır. Bu sənəd lisenziyalı bank, depozit və ya elektron pul xidməti göstərildiyini bəyan etmir. Təsdiqlənməmiş yeni maliyyə funksiyası işə salınmamalıdır.",
    ],
  ],
  [
    "balance-agreement",
    "Balansdan istifadə müqaviləsi",
    1,
    1,
    "Pul balansının uçotu, istifadəsi və hesab bağlanarkən hesablaşma.",
    [
      "Balansın mahiyyəti",
      "Balans hesab daxilində faktiki uçot edilən pul vəsaitini göstərirsə bonus, endirim və sınaq kreditindən ayrıca qeyd olunur. Balansın istifadə dairəsi yalnız hüquqi və texniki cəhətdən təsdiqlənmiş funksiyalarla məhdudlaşır. İstifadəçi depozit faizi və ya investisiya gəliri vədi almır.",
    ],
    [
      "İstifadə və uçot",
      "Balansla alınan məhsul və tutulacaq məbləğ təsdiqdən əvvəl görünür. Mədaxil, xərc, düzəliş və geri ödənişlər ayrı əməliyyat kimi tarixçədə saxlanılır. Texniki düzəlişin səbəbi audit edilir; uçot xətası istifadəçiyə əsassız borc yazmaq üçün istifadə olunmur.",
    ],
    [
      "Təhlükəsizlik tədbirləri",
      "Şübhəli giriş və ya mübahisəli mədaxil olduqda yalnız zəruri əməliyyat müvəqqəti dayandırıla bilər. Mümkün olduqda səbəb və yoxlama yolu bildirilir. Balansın bütöv şəkildə müsadirəsi avtomatik sanksiya deyil.",
    ],
    [
      "Hesablaşma",
      "Hesab bağlananda istifadə edilməmiş real vəsaitin taleyi tətbiq olunan qanun, ödənişin mənbəyi və açıq öhdəliklər üzrə müəyyən edilir. Bonusun qüvvədən düşməsi ilə pulun qaytarılması fərqləndirilir. Satıcı səhvi və qanuni imtina üzrə alıcının tələbləri qorunur.",
    ],
  ],
  [
    "digital-delivery",
    "Rəqəmsal məhsulların çatdırılma qaydaları",
    3,
    0,
    "Kod, oyun yükləməsi, hesab uyğunluğu və çatdırılma sübutları.",
    [
      "Çatdırılma kanalı",
      "Kod hesabın sifariş bölməsinə və ya sifarişdə açıqlanan təhlükəsiz kanala təqdim edilir. Oyun yükləməsi təsdiqlənmiş oyunçu identifikatoruna göndərilir. Məhsulun region və platforma uyğunluğu, icra üsulu və təxmini müddəti əvvəlcədən göstərilir.",
    ],
    [
      "Məlumatın yoxlanılması",
      "Alıcı oyunçu ID-si və serveri diqqətlə yoxlayır. Mümkün texniki doğrulama mövcuddursa nəticəsi göstərilir. İstifadəçinin ID təsdiqi platformanın həmin ID-ni düzgün ötürmək və razılaşdırılan məhsulu göndərmək öhdəliyini aradan qaldırmır.",
    ],
    [
      "Gecikmə və nasazlıq",
      "Avtomatik və manual çatdırılma fərqləndirilir. Gecikmə zamanı sifariş statusu yenilənir və istifadəçi dəstəyə müraciət edə bilər. Provayderin uğur cavabı ilə real çatdırılma barədə mübahisə varsa məlumatlar əlavə yoxlanılır.",
    ],
    [
      "Məxfilik və uyğunsuzluq",
      "Kodları və hesab məlumatlarını ictimai paylaşmayın. Kod işləmədikdə məhsul, xəta və aktivləşdirmə vaxtını bildirin; şifrə göndərməyin. Yanlış və ya qüsurlu məhsul üzrə qanuni düzəliş və geri ödəniş imkanları saxlanılır.",
    ],
  ],
  [
    "cancellation-policy",
    "Sifarişlərin ləğv edilməsi qaydaları",
    3,
    0,
    "İcradan əvvəl və sonra ləğv tələblərinin fərdi qiymətləndirilməsi.",
    [
      "Ləğv müraciəti",
      "Sifariş nömrəsini göstərərək ləğv tələbi göndərmək mümkündür. Sistem sifarişin ödənilmə, ehtiyat və icra vəziyyətini yoxlayır. Tələbin verilməsi ilə faktiki icranın dayandırılması mümkün qədər uzlaşdırılır.",
    ],
    [
      "İcradan əvvəl",
      "Ödənilməmiş sifariş açıqlanan texniki müddətdən sonra bağlana bilər. Ödəniş daxil olub icra başlamayıbsa tətbiq olunan imtina hüququ və ləğv imkanı yoxlanılır. Qanuni əsas olmadan yalnız daxili siyasətə istinadla tələb rədd edilmir.",
    ],
    [
      "İcradan sonra",
      "Rəqəmsal kodun açıqlanması və yükləmənin icrası ləğvin texniki imkanına təsir edə bilər. Bunun hüquqi nəticəsi məhsulun növü, verilmiş məlumat, ayrıca tələb olunan razılıq və qanuna əsasən müəyyən edilir. Qüsur və icra edilməmə barədə hüquqlar ayrıca saxlanılır.",
    ],
    [
      "Nəticənin bildirilməsi",
      "Qərar, faktiki mərhələ, geri qaytarılan məbləğ və ya rəddin əsası izah edilir. Provayderlə hesablaşma müddəti və bank emalı aydın ayrılır. İstifadəçiyə şikayət və xarici müdafiə yolları açıq qalır.",
    ],
  ],
  [
    "refund-policy",
    "Geri ödəniş və məhsul qaytarma siyasəti",
    3,
    0,
    "İcra edilməmə, qüsur, artıq ödəniş və qanuni imtina halları.",
    [
      "Tətbiq olunan hallar",
      "İcra edilməyən sifariş, qüsurlu və ya yanlış məhsul, təkrar tutulma və qanuni imtina kimi hallarda geri ödəniş tələbi yarana bilər. Rəqəmsal məhsul olması bütün qaytarmaları avtomatik istisna etmir. Hər hal faktiki sübut və qanun üzrə qiymətləndirilir.",
    ],
    [
      "Araşdırma üçün məlumat",
      "Sifariş nömrəsi, ödəniş istinadı və problemin təsviri kifayət etdikdə əlavə məlumat tələb edilmir. Məhsulun istifadəsi barədə zəruri yoxlama mütənasib aparılır. Kartın tam rekvizitləri, CVV və bank təsdiq kodu istənilmir.",
    ],
    [
      "Məbləğ və üsul",
      "Təsdiqlənən qaytarma mümkün və qanuni olduqda ilkin ödəniş mənbəyinə edilir. Başqa üsul aydın razılaşdırılır. Pulun yerinə bonus verilməsi istifadəçinin qanuni pul tələbinə məcburi alternativ deyil. Tutulacaq məbləğ yalnız qanuni əsas və açıqlanmış şərtlə müəyyən edilə bilər.",
    ],
    [
      "Müddət və qərar",
      "Qərar və icra tətbiq olunan qanuni müddətlər daxilində aparılmalıdır; hüquqşünas dəqiq məhsul təsnifatı və müddətləri dərcdən əvvəl təsdiqləyir. Bankın texniki emalı satıcının qaytarmanı başlatdığı vaxtdan ayrılır. Rəddin səbəbi və etiraz yolu bildirilir.",
    ],
  ],
  [
    "failed-payments",
    "Uğursuz ödənişlər üzrə qaydalar",
    3,
    0,
    "Gözləmədə, rədd edilmiş və natamam təsdiqli ödənişlər.",
    [
      "Statusların mənası",
      "Rədd edilmiş, gözləmədə, təsdiqlənmiş və qaytarılmış əməliyyatlar ayrılır. Brauzer xətası bankdan pul tutulmadığını mütləq göstərmir. Təkrar ödənişdən əvvəl sifariş və bank statusunu yoxlamaq tövsiyə olunur.",
    ],
    [
      "Tutulma ilə bağlı müraciət",
      "Sifarişdə ödəniş görünmür, lakin bank tutulma göstərirsə əməliyyat istinadı ilə dəstəyə yazın. Təchizatçı ilə uzlaşdırma aparılır. Müvəqqəti avtorizasiya ilə tamamlanmış köçürmə fərqləndirilir.",
    ],
    [
      "Təkrar cəhdlər",
      "Eyni sifariş üzrə təkrar sorğular idempotent qaydada işlənməlidir. Alternativ ödəniş üsuluna keçməzdən əvvəl əvvəlki cəhdin vəziyyəti nəzərə alınır. İkiqat ödəniş müəyyən edilərsə artıq məbləğ araşdırılaraq qanuna uyğun qaytarılır.",
    ],
    [
      "Məlumat təhlükəsizliyi",
      "Bank çıxarışında lazımsız məlumatları örtmək mümkündür. Araşdırma üçün tam kart nömrəsi və bank şifrəsi tələb edilmir. Fırıldaq ehtimalında istifadəçi bankı ilə də əlaqə saxlaya bilər; bu hüquq platformaya müraciətlə şərtləndirilmir.",
    ],
  ],
  [
    "wrong-id-rules",
    "Yanlış oyunçu ID-si və hesab məlumatları qaydaları",
    3,
    0,
    "ID təsdiqi və səhv yükləmənin səbəbinə uyğun həll.",
    [
      "İcradan əvvəl yoxlama",
      "Oyunçu ID-si, region və server düzgün daxil edilməlidir. Ekranda görünən yekun məlumat təsdiqlənir. Format yoxlaması hesabın sahibini və uyğunluğunu tam sübut etmir; mümkün ad yoxlaması əlavə köməkçi vasitədir.",
    ],
    [
      "Səhvin tez bildirilməsi",
      "Yanlışlıq aşkar edilən kimi sifariş nömrəsi ilə dəstəyə yazın. İcra başlamayıbsa düzəliş və dayandırma imkanı yoxlanılır. Düzəliş sifarişin qiymətinə və predmetinə təsir edərsə ayrıca təsdiq alınır.",
    ],
    [
      "İcradan sonrakı araşdırma",
      "Yükləmənin başqa hesaba geri qaytarılması texniki cəhətdən mümkün olmaya bilər. Təchizatçıdan bərpa və geri çağırma imkanı soruşulur. İstifadəçi səhvi, sistemin ötürmə səhvi və yanlış məlumat göstərilməsi ayrılıqda qiymətləndirilir.",
    ],
    [
      "Hüquqların qorunması",
      "ID təsdiqi satıcının öz səhvinə görə məsuliyyətini aradan qaldırmır. Tələb yalnız əvvəlcədən checkbox seçildiyinə görə rədd edilmir. Qərarda icra sübutu, bərpa imkanı və qanuni əsas izah olunur.",
    ],
  ],
  [
    "chargeback-policy",
    "Ödəniş mübahisələri və chargeback qaydaları",
    3,
    0,
    "Bank etirazlarının ədalətli araşdırılması və dublikat qaytarmanın qarşısı.",
    [
      "Etiraz hüququ",
      "İstifadəçi icazəsiz, təkrar və ya mübahisəli tutulma barədə bankına müraciət edə bilər. Digione ilə ilkin əlaqə məsələni sürətləndirə bilər, lakin bankın və qanunun verdiyi etiraz hüququnu ləğv etmir.",
    ],
    [
      "Sübutların toplanması",
      "Ödəniş təsdiqi, sifariş xülasəsi, çatdırılma qeydi və qəbul edilmiş müqavilə versiyası yalnız mübahisə üçün zəruri həcmdə təqdim olunur. IP və cihaz məlumatları yalnız ayrıca əsaslandırılmış və açıqlanmış hallarda işlənməlidir.",
    ],
    [
      "Müvəqqəti tədbirlər",
      "Yalnız mübahisə faktı saxtakarlığın sübutu deyil. Risklə bağlı məhdudiyyət fərdi və mütənasib seçilir. İstifadəçinin digər hüquqi müraciətlərə və qanuni geri ödəniş tələblərinə çıxışı saxlanılır.",
    ],
    [
      "Uzlaşdırma",
      "Bank qaytarması ilə platforma geri ödənişi eyni əməliyyat üzrə uzlaşdırılır. Eyni məbləğin iki dəfə alınması və ya qaytarılmasının qarşısı alınır. Əsassız cərimə və qabaqcadan qeyri-məhdud xərc öhdəliyi qoyulmur.",
    ],
  ],
  [
    "bonus-rules",
    "Bonus sistemindən istifadə qaydaları",
    4,
    0,
    "Bonus xalları, qazanma, istifadə və pul balansından fərqi.",
    [
      "Bonusun mahiyyəti",
      "Bonus xalı kampaniya üstünlüyüdür və real pul balansından ayrıca göstərilir. Qazanma əmsalı, uyğun məhsullar, istifadə limiti və müddəti faktiki konfiqurasiyada göstərilir. Nağdlaşdırma imkanı yoxdursa bu aydın bildirilir.",
    ],
    [
      "Qazanma və istifadə",
      "Bonus yalnız şərtləri yerinə yetirilmiş sifariş və ya açıqlanmış kampaniya üzrə hesablanır. Gözləmədə və təsdiqlənmiş bonus ayrılır. Xərclənəcək xal və endirim təsiri ödənişdən əvvəl görünür; eyni xalı iki dəfə istifadə etmək olmaz.",
    ],
    [
      "Ləğv və düzəliş",
      "Əsas sifariş ləğv olunduqda ona bağlı bonusun düzəlişi mütənasib aparıla bilər. Satıcının texniki səhvinə görə düzəliş səbəbi göstərilir. Bonus düzəlişi alıcının real pul geri ödənişi hüququnu avtomatik azalda bilməz.",
    ],
    [
      "Dəyişiklik və etiraz",
      "Mövcud qazanılmış bonusların taleyi əvvəlcədən açıqlanan şərt və qanun üzrə müəyyən edilir. Müddətin gizli qısaldılması və geriyə qüvvəli ağırlaşdırma tətbiq edilməməlidir. Hesablama səhvi dəstək vasitəsilə araşdırılır.",
    ],
  ],
  [
    "coupon-terms",
    "Endirim kuponlarının istifadə şərtləri",
    4,
    0,
    "Kuponun uyğunluğu, müddəti, limitləri və endirimin hesablanması.",
    [
      "Kupon məlumatları",
      "Kuponun dəyəri, faiz və ya sabit məbləğ olması, minimum alış, uyğun məhsullar, istifadə sayı və son tarixi istifadədən əvvəl açıqlanır. Fərdi kupon yalnız təyin olunmuş istifadəçiyə aid ola bilər.",
    ],
    [
      "Hesablama",
      "Endirim tətbiq edildikdən sonra yekun qiymət göstərilir. Digər endirimlə birləşmə yalnız açıq göstərilən şərtlərlə mümkündür. İstifadəçi ödənişi təsdiqləməzdən əvvəl kuponu çıxara və yekun məbləği görə bilər.",
    ],
    [
      "Ləğv və qaytarma",
      "Sifariş ləğv ediləndə kuponun yenidən istifadə imkanı kampaniya şərtləri və ləğvin səbəbi ilə müəyyən edilir. Geri ödəniş ödənilmiş faktiki məbləğə uyğun hesablanır; kuponun nominal dəyəri ayrıca pul ödənişi sayılmır.",
    ],
    [
      "Sui-istifadə",
      "Saxta hesablar, icazəsiz satış və proqram xətasından bilərəkdən yararlanma araşdırıla bilər. Təkcə eyni cihazdan istifadə avtomatik pozuntu sübutu deyil. Etiraz və düzəliş imkanı saxlanılır.",
    ],
  ],
  [
    "campaign-rules",
    "Kampaniya və aksiyaların qaydaları",
    4,
    0,
    "Kampaniyanın real parametrləri, müddəti və iştirak şəffaflığı.",
    [
      "Elanın tərkibi",
      "Hər kampaniyada təşkilatçı, başlanğıc və bitmə, uyğun şəxslər, məhsullar, minimum alış, limitlər, fayda və təqdim edilmə qaydası göstərilir. Reklam mesajı əsas məhdudiyyətləri gizlətmir və tam şərtlərə asan keçid verir.",
    ],
    [
      "İştirak və uçot",
      "İştirak faktı və nəticə serverdə real əməliyyatlarla yoxlanılır. Eyni əməliyyat təkrar üstünlük yaratmamalıdır. Məhdud sayda mükafat və ya stok tükənəndə bu vəziyyət istifadəçiyə bildirilməlidir.",
    ],
    [
      "Təsadüfi mexanizmlər",
      "Alışa bağlı təsadüfi mükafat kampaniyası ayrıca hüquqi təsnifat və tələb olunan prosedurlar təsdiqlənmədən aktiv edilmir. İnterfeysdə çarx görünməsi hüquqi icazə yaratmır. Tiraj və ani nəticə mexanizmlərinin fərqi ayrıca qiymətləndirilməlidir.",
    ],
    [
      "Dəyişikliklər",
      "Aktiv iştirakçının əldə etdiyi hüquqa mənfi təsir edən dəyişiklik geriyə tətbiq edilmir. Texniki nasazlıq olduqda dayandırma, bildiriş və ədalətli həll yolu seçilir. Şərtlərin və faktiki parametrlərin qəbul tarixindəki nüsxəsi saxlanılır.",
    ],
  ],
  [
    "wheel-rules",
    "Şans çarxında iştirak müqaviləsi",
    4,
    1,
    "Hüquqi təsnifat, real limitlər və təsdiqlənmiş mükafat mexanizmi.",
    [
      "Aktivləşdirmə şərti",
      "Bu ilkin layihə özlüyündə kampaniyanı keçirmək icazəsi deyil. Alışa bağlı təsadüfi mükafat mexanizmi üzrə hüquqşünas rəyi, tətbiq olunan lotereya rejimi və tələb olunan bildiriş və digər prosedurlar təsdiqlənmədən iştirak açılmır. Stimullaşdırıcı lotereyalar üçün tiraj tələbi ani çarxla ayrıca tutuşdurulmalıdır.",
    ],
    [
      "İştirak parametrləri",
      "Minimum alış, uyğun ödənişlər, gündəlik və həftəlik limitlər, fırlatma sayı, vaxt zonası, kampaniya tarixləri və mükafat siyahısı dərc olunan versiyaya real konfiqurasiyanın dəyişməz çıxarışı kimi əlavə edilir. Konfiqurasiya dəyişdikdə əvvəlki hüquqi təsdiq yeni parametrlərə avtomatik şamil edilmir.",
    ],
    [
      "Nəticə və ehtimallar",
      "Nəticə serverdə təsdiqlənmiş qayda ilə hesablanır. Mövcud olmayan və qazanılması faktiki mümkün olmayan mükafat aktiv mükafat kimi göstərilmir. Tətbiq olunan qanunun tələb etdiyi ehtimal, tiraj və mükafat fondu məlumatları açıqlanmalıdır. Ekrandakı animasiya nəticəni dəyişdirmir.",
    ],
    [
      "Mükafat və etiraz",
      "Mükafatın alınma üsulu, etibarlılığı, tələb olunan oyunçu məlumatı və təqdim vaxtı əvvəlcədən göstərilir. Nəticə və əməliyyat açarı saxlanılır. İştirakçı səhv və çatdırılmama barədə müraciət edə bilər; reklam razılığı mükafatın alınması üçün məcburi şərt deyil.",
    ],
  ],
  [
    "prize-rules",
    "Mükafatların təqdim edilməsi qaydaları",
    4,
    0,
    "Mükafatın mövcudluğu, tələb edilməsi, müddəti və çatdırılması.",
    [
      "Mükafatın təsviri",
      "Mükafatın adı, miqdarı, regionu, təqdim üsulu, ehtiyat məhdudiyyəti və etibarlılıq müddəti açıq göstərilir. Reklamda olmayan mükafatın varmış kimi təqdim olunması və qeyri-mümkün nəticənin aktiv göstərilməsi yolverilməzdir.",
    ],
    [
      "Tələb etmə",
      "Qalibdən yalnız təqdim üçün zəruri hesab identifikatoru və əlaqə məlumatı alınır. Şifrə və bank təsdiq kodu istənilmir. Qanuni yaş və digər uyğunluq şərtləri əvvəlcədən açıqlanır və mütənasib yoxlanılır.",
    ],
    [
      "Təqdim və alternativ",
      "Təqdim vaxtı real kampaniya şərtlərinə əsaslanır. Təşkilatçı səhvinə görə mükafat təqdim olunmadıqda ədalətli və qanuni həll təklif edilir. Mükafatın daha aşağı dəyərli alternativlə birtərəfli əvəzlənməsi avtomatik hüquq kimi nəzərdə tutulmur.",
    ],
    [
      "Müddət və şikayət",
      "Tələb müddəti əvvəlcədən görünür; gizli və geriyə tətbiq edilən müddət qoyulmur. Gecikmə və texniki maneələr fərdi qiymətləndirilir. Qalibin adının reklamda paylaşılması üçün ayrıca hüquqi əsas yoxlanılır.",
    ],
  ],
  [
    "campaign-abuse",
    "Kampaniyalardan sui-istifadənin qarşısının alınması qaydaları",
    4,
    0,
    "Əsaslandırılmış yoxlama, mütənasib tədbir və qərara etiraz.",
    [
      "Pozuntu nümunələri",
      "Saxta şəxsiyyət, oğurlanmış ödəniş, avtomatlaşdırılmış qayda pozuntusu, təkrar hesabla açıq limitdən yayınma və texniki zəifliyin bilərəkdən istismarı araşdırma əsası ola bilər. Hər bir siqnal əlavə qiymətləndirilir.",
    ],
    [
      "Yoxlama meyarları",
      "Yalnız zəruri və açıqlanmış məlumat istifadə edilir. Eyni IP, ailə və ya cihaz paylaşımı təkbaşına pozuntu qərarı üçün kifayət sayılmamalıdır. Tələb olunan əlavə sübutlar risklə mütənasib olmalıdır.",
    ],
    [
      "Tədbirlər",
      "Şübhəli üstünlük yoxlama zamanı müvəqqəti saxlanıla, təsdiqlənən əsassız bonus düzəldilə bilər. İstifadəçiyə səbəb və etiraz imkanı bildirilir. Real pul balansı və əlaqəsiz sifarişlər üzrə hüquqlar avtomatik ləğv edilmir.",
    ],
    [
      "Etiraz və uçot",
      "İlkin qərar yeni sübutlarla yenidən qiymətləndirilir. Əməkdaşın qərarı və düzəlişləri audit olunur. Səhv məhdudiyyət aradan qaldırılır və qanunla tələb olunan bərpa tədbirləri görülür.",
    ],
  ],
  [
    "streamer-agreement",
    "Yayımçı qeydiyyat müqaviləsi",
    5,
    1,
    "Yayımçı hesabı, tərəfdaşlıq sərhədləri və müqavilə təsdiqləri.",
    [
      "Hesab və kimlik",
      "Yayımçı hesabı platformanın müştəri hesabı ilə təhlükəsiz əlaqələndirilir. Yayım platforması, istifadəçi adı və əlaqə məlumatları düzgün təqdim edilir. Başqasının kanalı və ya adı ilə icazəsiz qeydiyyat edilmir.",
    ],
    [
      "Müqavilə əlaqəsi",
      "Qeydiyyat özü-özlüyündə əmək müqaviləsi, eksklüziv tərəfdaşlıq və ya ödəniş vədi yaratmır. Ödəniş, tapşırıq və kampaniya varsa ayrıca təsdiqlənmiş şərtlərdə predmet, məbləğ, vergi və müddət göstərilməlidir.",
    ],
    [
      "Sənədlərin qəbulu",
      "Qeydiyyat, tərəfdaşlıq, widget lisenziyası və brend qaydaları ayrı qruplarla qəbul edilir. Məxfilik haqqında tanışlıq ayrıca göstərilir. Qəbulun versiyası, vaxtı və hash dəyəri yayımçı tarixçəsində görünür.",
    ],
    [
      "Xitam və açıq öhdəliklər",
      "Hesab dayandırıldıqda mövcud ödəniş və qanuni tələblər ayrıca hesablanır. Məxfi tokenlər ləğv edilir. Mübahisə və məlumat hüquqlarına çıxış saxlanılır; şərtlər geriyə qüvvə ilə dəyişdirilmir.",
    ],
  ],
  [
    "streamer-partnership",
    "Digione Streamer tərəfdaşlıq şərtləri",
    5,
    1,
    "Kampaniya tapşırıqları, ödənişlər, hesabat və sponsorluq.",
    [
      "Tapşırığın razılaşdırılması",
      "Reklamın müddəti, kanal, yerləşmə, məzmun, nəticə meyarı və materiallar konkret kampaniya razılaşmasında göstərilir. Təsdiqlənməmiş məbləğ və gəlir zəmanəti uydurulmur. Tərəflərin hüquqi və vergi statusu ayrıca yoxlanılır.",
    ],
    [
      "İcra və açıqlama",
      "Yayımçı reklamı qanuna və platforma qaydalarına uyğun aydın işarələyir. Yanlış qiymət, əsassız nəticə vədi və gizli sponsorluqdan istifadə edilmir. Digione verilən reklam materiallarının düzgünlüyünü və istifadəyə hüququnu təmin etməlidir.",
    ],
    [
      "Ödəniş və hesabat",
      "Ödəniş əsası, hesablaşma tarixi, təsdiq proseduru, vergilər və mümkün tutulmalar konkret yazılı şərtlə müəyyən edilir. Statistik məlumatlar zəruri həcmdə və təhlükəsiz kanalla paylaşılır. Saxta baxış və kliklər qəbul edilmir.",
    ],
    [
      "Dayandırma və mübahisə",
      "Pozuntu zamanı mümkün olduqda düzəliş imkanı verilir. Kampaniyanın ləğvi artıq düzgün icra edilmiş xidmətə görə qanuni ödəniş tələbini avtomatik aradan qaldırmır. Hüquqlar və məxfilik öhdəlikləri xitamdan sonra tətbiq olunan həcmdə saxlanılır.",
    ],
  ],
  [
    "widget-license",
    "Reklam widgetlərindən istifadə lisenziyası",
    5,
    1,
    "OBS widgetlərinin məhdud istifadəsi və məxfi URL-lərin qorunması.",
    [
      "Lisenziyanın həcmi",
      "Digione hüquqlarına malik olduğu widget kodu və materiallarını təsdiqlənmiş yayımçıya öz yayımında göstərmək üçün məhdud, qeyri-eksklüziv istifadə icazəsi verir. Mülkiyyət və müəlliflik hüququ ötürülmür. Üçüncü tərəf elementlərinə onların qanuni şərtləri tətbiq olunur.",
    ],
    [
      "İcazə verilən istifadə",
      "Widget OBS Browser Source və uyğun yayım vasitəsində təqdim olunan ölçü və görünüş seçimləri ilə işlədilə bilər. Təhlükəsizlik yoxlamalarını aşmaq, tokeni satmaq, başqasının hesabına qoşmaq və brendi aldadıcı məzmunda göstərmək qadağandır.",
    ],
    [
      "URL təhlükəsizliyi",
      "Widget bağlantısı məxfi giriş nişanı daşıyır. Onu ictimai paylaşmayın və ekran görüntüsündə açıq göstərməyin. Sızma ehtimalında tokeni yeniləyin. Digione idarəetmə girişini və token dəyişikliklərini mütənasib təhlükəsizlik tədbirləri ilə qoruyur.",
    ],
    [
      "Xitam və yenilik",
      "Hesab və kampaniya hüququ bitdikdə istifadə dayandırıla bilər. Əhəmiyyətli lisenziya dəyişiklikləri ayrıca versiya ilə bildirilir. Texniki nasazlıq üzrə məsuliyyət və istifadəçinin məcburi hüquqları qanuna uyğun qiymətləndirilir; bütün risklər qeyri-məhdud yayımçıya ötürülmür.",
    ],
  ],
  [
    "brand-guidelines",
    "Digione loqosu və brend materiallarından istifadə qaydaları",
    5,
    1,
    "Rəsmi loqoların proporsiyası, rejim variantları və icazəli məzmun.",
    [
      "Rəsmi materiallar",
      "Yalnız paneldə təqdim olunan təsdiqlənmiş materiallardan istifadə olunur. Ağ-sarı variant tünd fonda, qara-sarı variant açıq fonda oxunaqlı saxlanılır. Loqonun proporsiyası və orijinal keyfiyyəti qorunur; fon əlavə etmək, dartmaq və hissələri dəyişmək üçün ayrıca icazə lazımdır.",
    ],
    [
      "Brendin təqdimatı",
      "Loqo Digione-nin sponsorluğunu faktiki razılaşmadan artıq göstərməməlidir. Rəsmi nümayəndəlik, zəmanət və eksklüzivlik yalnız təsdiqlənmiş həcmdə bəyan edilir. Yanıltıcı qiymət və qanunsuz məzmunla birləşdirmək olmaz.",
    ],
    [
      "Hüquqlar",
      "Materialların istifadəsi ticarət nişanı və müəlliflik hüququnu yayımçıya keçirmir. Üçüncü tərəf oyun və platforma loqolarının istifadəsi onların hüquqlarına uyğun olmalıdır. Müəlliflik və mənşə barədə yanlış məlumat verilmir.",
    ],
    [
      "Düzəliş və xitam",
      "Oxunaqlılıq və qayda pozuntusu olduqda düzəliş istənilə bilər. İcazə bitdikdə yeni reklamda materialdan istifadə dayandırılır. Əvvəlki yayımların arxivinə tətbiq edilən şərtlər kampaniya razılaşmasında aydın müəyyən edilir.",
    ],
  ],
  [
    "streamer-conduct",
    "Yayımçıların davranış qaydaları",
    5,
    0,
    "Dürüst reklam, qarşılıqlı hörmət və təhlükəsiz icma.",
    [
      "Davranış",
      "Yayımçı reklam yerləşdirərkən təhdid, ayrı-seçkilik, şəxsi məlumatların qanunsuz paylaşılması və qanunsuz məhsul təşviqindən çəkinir. Qanuni tənqid və əsaslandırılmış şikayət qayda pozuntusu kimi təqdim edilmir.",
    ],
    [
      "Düzgün məlumat",
      "Məhsulun qiyməti, regionu və məhdudiyyətləri barədə təsdiqlənmiş məlumat istifadə olunur. Mövcud olmayan mükafat, zəmanətli qazanc və qeyri-real nəticə vədi verilmir. Səhv aşkar ediləndə mümkün qədər tez düzəldilir.",
    ],
    [
      "İzləyicilərin qorunması",
      "İzləyicidən şifrə, bank təsdiqi və widget tokeni istənilmir. Yaşa həssas kampaniyalarda qanuni tələblər və platforma məhdudiyyətləri nəzərə alınır. Reklam və şəxsi rəy arasındakı əlaqə aydın açıqlanır.",
    ],
    [
      "Araşdırma",
      "Şikayət və sübutlar fərdi yoxlanılır. Mümkün olduqda düzəliş fürsəti və qərara etiraz yolu verilir. Təhlükəyə görə təcili tədbir səbəb və təsirlə mütənasib olmalıdır.",
    ],
  ],
  [
    "advertising-disclosures",
    "Reklam və sponsorluq açıqlamaları",
    5,
    0,
    "Kommersiya əlaqəsinin izləyiciyə aydın bildirilməsi.",
    [
      "Açıq işarələmə",
      "Ödəniş, hədiyyə məhsul, komissiya və ya digər kommersiya münasibəti olan təqdimat izləyicinin aydın görə biləcəyi reklam və sponsorluq açıqlaması ilə verilir. Açıqlama yalnız gizli keçiddə və ya anlaşılmaz qısaltmada saxlanılmır.",
    ],
    [
      "Yayımda görünmə",
      "Açıqlama reklam təqdimatı ilə uyğun vaxtda və oxunaqlı formada görünür. Platformanın sponsorlu məzmun alətləri tələb olunursa onlardan da istifadə edilir. Widget loqosu təkbaşına bütün hüquqi açıqlama tələblərini əvəz etmir.",
    ],
    [
      "İddialar və kampaniyalar",
      "Qiymət, endirim və mükafat haqqında iddia sübut edilə bilən faktlara söykənir. Kampaniya müddəti, şərtlər və təşkilatçıya keçid göstərilir. Hüquqi statusu təsdiqlənməyən təsadüfi mükafat kampaniyası reklam edilmir.",
    ],
    [
      "Məsuliyyət bölgüsü",
      "Digione verdiyi materialı, yayımçı isə onu təqdim etmə üsulunu öz öhdəlikləri çərçivəsində yoxlayır. Konkret müqavilə qanunun reklam iştirakçılarına qoyduğu məcburi məsuliyyəti aradan qaldıra bilməz. Dərcdən əvvəl aktual reklam qanunu və kampaniya növü yoxlanılır.",
    ],
  ],
  [
    "streamer-suspension",
    "Yayımçı hesabının dayandırılması qaydaları",
    5,
    0,
    "Riskə uyğun tədbir, bildiriş və tərəfdaşlıq hesablaşmaları.",
    [
      "Əsaslar",
      "Məxfi tokenin sızması, saxta kampaniya hesabatı, hüquqa zidd reklam və əsaslandırılmış təhlükəsizlik riski hesabın və ya konkret widgetin dayandırılmasına səbəb ola bilər. Qanuni müraciət və reklamdan kənar əsaslandırılmış tənqid avtomatik əsas deyil.",
    ],
    [
      "Prosedur",
      "Mümkün olduqda xəbərdarlıq, səbəb və düzəliş müddəti verilir. Təcili riskdə əvvəlcə təsirlənən funksiya məhdudlaşdırılır. Hüquqi və təhlükəsizlik baxımından açıqlanması mümkün məlumat yayımçıya çatdırılır.",
    ],
    [
      "Hesablaşma və materiallar",
      "Dayandırma qəbul edilmiş xidmətə görə qanuni ödənişi və şəxsi məlumat hüquqlarını ləğv etmir. Kampaniya materiallarının yeni istifadəsi və tokenlərin etibarlılığı ayrıca idarə olunur. Borc və zərər tələb edilirsə hüquqi əsası göstərilir.",
    ],
    [
      "Etiraz və bərpa",
      "Yayımçı əlavə sübutla yenidən baxılma tələb edə bilər. Təhlükə aradan qalxdıqda hesab və tokenlər uyğun qaydada bərpa edilir və ya yenilənir. Qərar və dəyişikliklər auditdə saxlanılır.",
    ],
  ],
  [
    "widget-link-security",
    "Widget bağlantılarının təhlükəsizliyi qaydaları",
    5,
    0,
    "Məxfi tokenlərin istifadəsi, rotasiyası və sızmaya cavab.",
    [
      "Məxfi məlumat",
      "Widget URL-si yayıma oxuma girişi verən məxfi nişan daşıyır. Onu açıq çat, sosial profil, ümumi ekran görüntüsü və ictimai kod deposunda paylaşmaq olmaz. OBS konfiqurasiyası da bu baxımdan qorunur.",
    ],
    [
      "Giriş ayrılığı",
      "İctimai widget animasiyası panelin idarəetmə səlahiyyəti vermir. İdarəetmə yalnız hesab sessiyası və icazə yoxlaması ilə aparılır. Widget URL-si dəstəyə göndərilməlidirsə məxfi kanal və zərurət qiymətləndirilir.",
    ],
    [
      "Sızma və yenilənmə",
      "Sızma ehtimalında paneldən token yenilənir və OBS mənbəsində yeni URL yazılır. Köhnə nişanın ləğvi ilə əlaqəli görüntü qısa müddət dayana bilər. Təhlükəsizlik hadisəsi dəstəyə bildirilir.",
    ],
    [
      "Platformanın öhdəliyi",
      "Tokenlər proqnozlaşdırılmayan formada yaradılır, serverdə təhlükəsiz yoxlanılır və başqa yayımçı hesabına daxilolma vermir. URL-lər bildiriş və ümumi analitika qeydlərində açıq yayılmamalıdır. Texniki təhlükəsizlik və məlumatın saxlanması ayrıca nəzərdən keçirilir.",
    ],
  ],
  [
    "support-terms",
    "Canlı dəstək xidmətindən istifadə qaydaları",
    6,
    0,
    "AI və real operatorla ünsiyyət, xidmət sərhədləri və məxfilik.",
    [
      "Xidmət barədə bildiriş",
      "Canlı dəstək süni intellekt və real operatorlar vasitəsilə təqdim oluna bilər. Hansı növ cavab verildiyi interfeysdə aydın göstərilməlidir. Müraciətlər xidmət və təhlükəsizlik məqsədilə məxfilik və saxlanma siyasətinə uyğun işlənir.",
    ],
    [
      "Müraciətin tərkibi",
      "Sifariş nömrəsi və problemin təsvirini göndərin. Şifrə, CVV, bank birdəfəlik kodu və zəruri olmayan şəxsiyyət sənədini paylaşmayın. Həssas məlumatın göndərilməsi lazım olduqda ayrıca təhlükəsiz kanal və hüquqi əsas müəyyən edilir.",
    ],
    [
      "Cavab və eskalasiya",
      "AI cavabı səhv ola bilər; istifadəçi operatora keçid və qərarın yoxlanılmasını istəyə bilər. Geri ödəniş və hesab məhdudiyyəti kimi hüquqi təsiri olan qərarlar yalnız səlahiyyətli prosedurla verilir. Çatdakı ümumi cavab qanuni hüquqları dəyişmir.",
    ],
    [
      "Əlavə məqsədlər",
      "Yazışmaların AI modelinin təlimi, reklam profili və digər əlavə məqsədlə istifadəsi xidmətin göstərilməsi ilə eyniləşdirilmir. Belə istifadə üçün əvvəlcədən ayrıca hüquqi əsas, bildiriş və lazım olduqda könüllü razılıq tələb olunur. Bu ilkin layihə həmin istifadəyə icazə vermir.",
    ],
  ],
  [
    "ai-terms",
    "Süni intellekt assistentindən istifadə şərtləri",
    6,
    0,
    "AI cavablarının məhdudiyyətləri, insan nəzarəti və məlumat minimumu.",
    [
      "Funksiya və şəffaflıq",
      "AI assistent məhsul və platforma barədə məlumat verməyə, müraciəti yönləndirməyə kömək edir. İstifadəçi AI ilə danışdığını bilməlidir. Assistentin cavabı insan tərəfindən yoxlanmış hüquqi və maliyyə məsləhəti və ya sifarişin icrasına zəmanət deyil.",
    ],
    [
      "İnsan müdaxiləsi",
      "Səhv və ya anlaşılmaz cavabda operatora müraciət yolu əlçatan saxlanılır. Hüquqlara təsir edən ödəniş və hesab qərarları səlahiyyətli əməkdaş və yoxlanılmış sistem proseduru ilə qiymətləndirilir. AI xətası qanuni düzəliş öhdəliyini istisna etmir.",
    ],
    [
      "Məlumat və təchizatçı",
      "AI-yə göndərilən mətn minimumlaşdırılır və lazım olduqda məxfi məlumatlar çıxarılır. Aktiv provayder, yerləşmə, saxlanma və təlim parametrləri emal reyestrində açıqlanmalıdır. Provayderin standart təlim istifadəsi hüquqi yoxlamasız qəbul edilməməlidir.",
    ],
    [
      "Qadağan edilən məzmun",
      "Başqasının şəxsi məlumatını, şifrə və kart təhlükəsizlik kodunu göndərməyin. Sistemi aldatmaq, icazəsiz məlumat almaq və zərərli avtomatlaşdırma cəhdləri məhdudlaşdırıla bilər. Məhdudiyyət tətbiq olunanda məlumat hüquqları üçün alternativ kanal saxlanılır.",
    ],
  ],
  [
    "chat-retention",
    "Çat məlumatlarının saxlanılması siyasəti",
    6,
    0,
    "Yazışmaların məqsədi, giriş nəzarəti və təsdiqlənmiş saxlama meyarları.",
    [
      "Saxlanılan məlumat",
      "Müraciət mətni, əlaqəli sifariş istinadı, cavab, operator identifikatoru və vaxt xidməti izləmək üçün saxlanıla bilər. Fayllar ayrıca təhlükəsizlik və giriş yoxlamasından keçir. Həssas məlumat zərurətsiz saxlanmamalıdır.",
    ],
    [
      "Məqsəd və giriş",
      "Məlumat müraciətin həlli, xidmət təhlükəsizliyi və əsaslandırılmış mübahisənin araşdırılması üçün işlənir. Yalnız iş üzrə ehtiyacı olan operator və administrator giriş alır. İxrac və paylaşım ayrıca səlahiyyətlə idarə olunur.",
    ],
    [
      "Müddət və silinmə",
      "Çat və əlavə fayllar üçün hüquqi əsaslandırılmış müddət və ya sonlanma meyarı şirkətin təsdiqlənmiş saxlama cədvəlində göstərilməlidir. Açıq mübahisə üzrə zəruri saxlama ayrıca qeydə alınır. Bu mətn əsassız daimi saxlamaya icazə vermir.",
    ],
    [
      "Təlim və hüquqlar",
      "Xidmət yazışmasının saxlanması AI təliminə və reklam istifadəsinə avtomatik əsas yaratmır. İstifadəçi əldə etmə, düzəliş və silinmə müraciəti verə bilər. Cavabda tətbiq olunan istisna, saxlanılan məlumat və səbəblər aydın izah olunur.",
    ],
  ],
  [
    "operator-conduct",
    "Operatorlarla ünsiyyət qaydaları",
    6,
    0,
    "Hörmətli xidmət, məxfilik və operator səlahiyyətlərinin sərhədləri.",
    [
      "Qarşılıqlı hörmət",
      "Operator və istifadəçi təhqir, təhdid və ayrı-seçkilikdən çəkinir. Emosional narazılıq şikayətin mahiyyətini araşdırmamaq üçün əsas deyil. Təhlükəli davranışda yalnız uyğun əlaqə kanalı müvəqqəti məhdudlaşdırıla bilər.",
    ],
    [
      "Operatorun öhdəliyi",
      "Operator düzgün məlumat verir, bilmədiyi məsələni səlahiyyətli şəxsə yönləndirir və məxfi məlumatı kənara açıqlamır. Sifariş, ödəniş və hesab dəyişiklikləri yalnız icazə verilən prosedurla aparılır. İstifadəçidən şəxsi hesaba ödəniş istənilmir.",
    ],
    [
      "Şəxsiyyət yoxlaması",
      "Hesaba aid məlumat açıqlanmazdan əvvəl zəruri və mütənasib yoxlama aparılır. Şifrə, CVV və birdəfəlik bank kodu yoxlama vasitəsi deyil. Qanuni nümayəndə və etibarnamə tələbləri faktiki əməliyyata görə yoxlanılır.",
    ],
    [
      "Şikayət",
      "Operator davranışı üzrə müraciət ayrıca qeyd edilir və mümkün olduqda həmin qərardan müstəqil əməkdaş tərəfindən qiymətləndirilir. İstifadəçi şikayətinə görə xidmət və qanuni hüquqlardan məhrum edilmir. Araşdırma nəticəsi məxfiliyi qorumaqla bildirilir.",
    ],
  ],
  [
    "complaints-policy",
    "Şikayət və müraciətlərin araşdırılması qaydaları",
    6,
    0,
    "Qeydiyyat, izləmə, əsaslandırılmış cavab və etiraz.",
    [
      "Qeydiyyat",
      "Müraciət təsdiqlənmiş əlaqə kanalı və ya profil vasitəsilə qəbul edilir. Növ, qısa təsvir, əlaqəli əməliyyat və əlaqə vasitəsi qeyd olunur. Şəxsi məlumat hüquqları üzrə müraciətlər ayrıca izləmə nömrəsi alır.",
    ],
    [
      "Prioritet və müddət",
      "Təhlükəsizlik, pul itkisi və məlumat sızması kimi təcili hallar uyğun prioritetlə araşdırılır. Hər növ üçün qanuni müddət və təsdiqlənmiş daxili xidmət meyarı hüquqşünas tərəfindən müəyyən edilməlidir. Qanuni müddət bəhanəsiz uzadıla bilməz.",
    ],
    [
      "Qərarın əsasları",
      "Araşdırma faktlara və əlaqəli qeydlərə söykənir. Cavabda görülən tədbir, mümkün həll, rəddin hüquqi və faktiki səbəbi və əlavə müraciət yolu göstərilir. İstifadəçinin susması qəbul və ya hüquqdan imtina kimi qəbul edilmir.",
    ],
    [
      "Yenidən baxılma",
      "Yeni sübutla qərara etiraz etmək mümkündür. Daxili araşdırma səlahiyyətli dövlət orqanına və məhkəməyə müraciət hüququnu məhdudlaşdırmır. Müraciətin özü marketinq məqsədi ilə istifadə edilmir.",
    ],
  ],
];
const escape = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const statutory = {
  "sales-agreement":
    "Elektron ticarət haqqında Qanunun 9.1-ci maddəsi müqavilənin icrasından 7 iş günü ərzində səbəbsiz və cəriməsiz imtinanı nəzərdə tutur. Müddətin başlanğıcı 9.2–9.3-cü maddələrin məlumatlandırma şərtlərinə uyğun müəyyən edilir. 9.4-cü maddə üzrə uyğun imtinada ödənilən məbləğ əlavə xərc olmadan 7 gün ərzində qaytarılır. 9.5-ci maddədəki istisnalar yalnız faktiki və hüquqi şərtləri ödənəndə tətbiq olunur; alıcının razılığı ilə erkən icranın konkret məhsula təsiri hüquqi yoxlamada müəyyən edilir. Qüsur və icra edilməmə üzrə hüquqlar ayrıca qorunur.",
  "refund-policy":
    "Elektron ticarət haqqında Qanunun 9.1–9.4-cü maddələrinə uyğun imtina tətbiq ediləndə 7 iş günlük imtina və 7 günlük geri qaytarma qaydası nəzərə alınır. Müddətin başlanğıcı və mümkün istisna faktiki məlumatlandırma və məhsul üzrə yoxlanılır; bu, bütün rəqəmsal qaytarmalara qadağa deyil.",
  "cancellation-policy":
    "Elektron ticarət haqqında Qanunun 9-cu maddəsindəki imtina hüququ və məlumatlandırmaya bağlı başlanğıc qaydaları saxlanılır. Sadəcə kodun rəqəmsal olması istisnanın tətbiqini sübut etmir; erkən icra üçün hüquqi şərtlər və ayrıca seçim yoxlanılmalıdır.",
  "data-processing":
    "Fərdi məlumatlar haqqında Qanunun 8-ci maddəsi üzrə razılığın forması və əhatəsi, 9-cu maddə üzrə emal şərti ayrıca yoxlanılır. Checkbox qeydi gücləndirilmiş elektron imza sayılmır. Tələb olunan yazılı və ya gücləndirilmiş imzalı razılıq lazım gəldikdə ayrıca təmin edilir; xidmət müqaviləsinə istinad bu formal tələbi özlüyündə əvəz etmir.",
};
export const drafts = rows.map(
  ([slug, title, c, contract, summary, ...sections]) => ({
    slug,
    title,
    category: categories[c],
    is_contract: !!contract,
    summary,
    body_html:
      `<p><strong>İlkin hüquqi layihə — hüquqşünas tərəfindən yoxlanılmayıb, qüvvəyə minməyib.</strong></p><p>Bu sənəd Digione rəqəmsal ticarət platforması üçün hazırlanıb. Operatorun təsdiqlənmiş hüquqi adı, statusu, VÖEN-i, ünvanı və əlaqə rekvizitləri hüquqi yoxlamadan sonra dərc olunan nüsxəyə daxil edilməlidir.</p>` +
      (statutory[slug] ? `<p>${escape(statutory[slug])}</p>` : "") +
      sections
        .map(
          ([h, b], i) =>
            `<h2 id="section-${i + 1}">${i + 1}. ${escape(h)}</h2><p>${escape(b)}</p>`,
        )
        .join("") +
      `<h2 id="rights">5. Məcburi hüquqlar və əlaqəli sənədlər</h2><p>Azərbaycan Respublikasının tətbiq olunan məcburi normaları və istehlakçının qanunla qorunan hüquqları üstün tutulur. Bu sənəddəki müddəa qanuni müdafiəni əsassız məhdudlaşdırırsa həmin həcmdə tətbiq edilmir. Sifarişə aid xüsusi şərt ödənişdən əvvəl açıqlanır. Məxfilik, geri ödəniş və şikayət qaydaları hüquqi məlumatlar mərkəzində ayrıca təqdim olunur.</p><h2 id="version">6. Versiya, bildiriş və müraciət</h2><p>Yalnız hüquqi yoxlamadan keçmiş, səlahiyyətli administrator tərəfindən yayımlanmış və qüvvəyə minmiş versiya tətbiq edilir. Qəbul tələb edilirsə versiya və mətnin hash dəyəri ilə sübut saxlanılır. Əhəmiyyətli dəyişikliklər xülasə və qüvvəyə minmə vaxtı ilə bildirilir; qanunla tələb olunan bildiriş müddəti nəzərə alınır. Yeni mətn əvvəlki sifarişlərə səssiz tətbiq olunmur. İstifadəçi profilindən və təsdiqlənmiş əlaqə kanalından sual, etiraz və məlumat hüququ müraciəti göndərə bilər.</p>`,
    sources,
  }),
);
export const requirements = {
  registration: [
    ["terms", "contract", "account"],
    ["registration-agreement", "contract", "account"],
    ["privacy", "acknowledgement", "privacy"],
    ["data-processing", "acknowledgement", "privacy"],
  ],
  login: [
    ["terms", "contract", "account"],
    ["registration-agreement", "contract", "account"],
    ["privacy", "acknowledgement", "privacy"],
    ["data-processing", "acknowledgement", "privacy"],
  ],
  checkout: [
    ["sales-agreement", "contract", "sale"],
    ["payment-terms", "contract", "sale"],
    ["digital-delivery", "acknowledgement", "delivery"],
    ["refund-policy", "acknowledgement", "delivery"],
  ],
  topup: [
    ["topup-rules", "contract", "topup"],
    ["balance-agreement", "contract", "topup"],
    ["refund-policy", "acknowledgement", "topup"],
  ],
  wheel: [
    ["wheel-rules", "contract", "wheel"],
    ["prize-rules", "contract", "wheel"],
  ],
  "streamer-registration": [
    ["streamer-agreement", "contract", "streamer"],
    ["streamer-partnership", "contract", "streamer"],
    ["widget-license", "contract", "widget"],
    ["brand-guidelines", "contract", "widget"],
    ["privacy", "acknowledgement", "privacy"],
  ],
  "streamer-login": [
    ["streamer-agreement", "contract", "streamer"],
    ["streamer-partnership", "contract", "streamer"],
    ["widget-license", "contract", "widget"],
    ["brand-guidelines", "contract", "widget"],
    ["privacy", "acknowledgement", "privacy"],
  ],
  widget: [["widget-license", "contract", "widget"]],
  support: [
    ["support-terms", "acknowledgement", "support"],
    ["privacy", "acknowledgement", "support"],
    ["ai-terms", "acknowledgement", "support"],
    ["chat-retention", "acknowledgement", "support"],
  ],
};
