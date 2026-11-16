# Tạp hoá Ông Ba — bộ cảnh TikTok LIVE

Quầy tạp hoá vỉa hè Việt Nam bằng 3D, ông lão ngồi bán hàng và thỉnh thoảng kể chuyện. Bộ cảnh có chuyển động, lời thoại tiếng Việt, bảng điểm quà, mục tiêu nâng cấp quầy và hiệu ứng tương tác qua TikFinity.

## Mở nhanh trên Windows

1. Giải nén đầy đủ thư mục, giữ nguyên `public`, `lib`, `scripts` và các tệp đi kèm.
2. Nhấp đúp **BAT-DAU.cmd** để mở bảng điều khiển.
3. Nhấp đúp **MO-MAN-HINH-PHAT.cmd** để mở cảnh trong cửa sổ **Google Chrome dọc 9:16**, không có thanh địa chỉ và dải đen rộng hai bên. Cửa sổ tự thu nhỏ vừa màn hình theo tỷ lệ **1080 × 1920**; trên màn hình đủ lớn, phần cảnh hiển thị ở đúng kích thước này. Thanh tiêu đề luôn nằm trong màn hình để bạn kéo di chuyển. Mở lại file sẽ đưa cửa sổ cảnh đang mở về đúng kích thước và vị trí. Máy cần cài Google Chrome.
4. Mở **TikFinity Desktop** và **TikTok LIVE Studio** khi cần kết nối phiên LIVE. Bộ cảnh không tự mở hai ứng dụng và không tự bắt đầu phát sóng.

| Màn hình | Địa chỉ |
| --- | --- |
| Bảng điều khiển | [http://127.0.0.1:3210/control](http://127.0.0.1:3210/control) |
| Nguồn hình để phát | [http://127.0.0.1:3210/overlay](http://127.0.0.1:3210/overlay) |

Máy cần **Node.js 22 trở lên** có WebSocket tích hợp. Máy hiện tại đã có Node.js 24. Thư viện 3D và âm thanh đã được đóng kèm; **không cần `npm install` để chạy bản đầy đủ**. Nếu chuyển sang máy khác chưa có Node.js, cài từ [nodejs.org](https://nodejs.org/).

## Đưa vào LIVE Studio

Thêm nguồn **Link / Liên kết** với URL `http://127.0.0.1:3210/overlay`, đặt kích thước **1080 × 1920**, cho vừa khung dọc và bật âm thanh nguồn. Dùng bảng điều khiển để thử câu nói và hiệu ứng trước khi phát.

Kích thước xem trước của cửa sổ Chrome không đổi kích thước nguồn Link: khi phát LIVE, vẫn đặt nguồn **1080 × 1920**.

Nếu nguồn Link không hỗ trợ hình hoặc âm thanh trên bản LIVE Studio của bạn, mở URL cảnh bằng Chrome/Edge, nhấp để cho phép tiếng rồi dùng **Window capture / Chụp cửa sổ** cùng nguồn âm thanh trình duyệt/hệ thống. Ghi thử và xem lại để xác nhận cả hình lẫn tiếng; tránh thu cùng âm thanh hai lần.

Xem [TIKFINITY.md](TIKFINITY.md) để có hướng dẫn kết nối và xử lý lỗi đầy đủ. TikFinity Desktop dùng WebSocket `ws://localhost:21213/`; bộ cảnh tự nối và thử nối lại. Cần TikFinity đang nhận sự kiện từ phòng LIVE để có tương tác thật.

## Nội dung và điều khiển

### Ông Ba AI: hiểu bình luận, nhớ chuyện trong tiệm và trả lời bằng giọng

Trong bảng điều khiển có mục **Ông Ba AI**. Bật AI, dán khóa **Gemini Developer API**, rồi bấm **Lưu AI**. Mặc định dùng `gemini-3.1-flash-lite` ở mức suy nghĩ tối thiểu, ưu tiên bình luận, mặc định cách 3 giây giữa các lượt AI, tối đa 150 yêu cầu/ngày theo giờ Việt Nam. Khóa đã lưu được giữ lại khi ô mật khẩu để trống; khóa chỉ nằm phía máy chủ trong `.runtime/ai-config.json`, không xuất hiện trong mã trang, sự kiện màn hình phát hoặc gói ZIP. Có thể đặt biến môi trường `GEMINI_API_KEY` trên máy mới trước lần cấu hình đầu tiên.

- **Trò chuyện:** Ông Ba trả lời tiếng Việt, xưng ông, hiền và vui tính; mỗi bình luận được chọn nhận một câu hoặc mệnh đề đủ ý, ưu tiên 18–28 ký tự và tối đa 40 ký tự để đọc nhanh. Những lời nhờ uống trà hoặc gọi mèo có thể dùng hoạt cảnh tương ứng.
- **Nhớ tình huống:** giữ tối đa 40 sự kiện và 6 lượt trao đổi trong RAM trong khoảng 20 phút; gồm người vừa trò chuyện, quà đã nhận, bão/chó/gió và thời tiết/cấp tiệm. Ngữ cảnh gửi Gemini được lược gọn từ những chuyện liên quan, vẫn kèm cảnh hiện tại, hội thoại cùng người xem và bình luận đính chính mới. Người đang hỏi được phân biệt với người kích hoạt quà. Không lưu lịch sử bình luận vào trạng thái phiên. Chỉ dùng sự kiện TikFinity thực sự chuyển đến.
- **Phản ứng theo tình huống:** bật riêng để tạo lời đáp theo quà, chia sẻ và diễn biến vừa xảy ra. Hiệu ứng và điểm quà xử lý ngay, lời AI chờ lượt nói; AI không tự thay đổi điểm hoặc cấp tiệm.
- **Thử trước khi LIVE:** nhập “Ông có bán chịu không?” rồi bấm **Thử bình luận**. Thử bão, sau đó hỏi “Vừa rồi tiệm có chuyện gì?” để kiểm tra ngữ cảnh. Các nút thử không cộng điểm quà thật nhưng có dùng hạn mức Gemini và tác động lên màn hình phát đang mở.
- **Xóa trí nhớ AI** xóa chuyện vừa nhớ, hủy câu trả lời đang chuẩn bị và không đặt lại điểm quà. Tắt AI, tắt giọng hoặc tạm nghỉ sẽ ngừng lời AI. Số lượt trong ngày vẫn giữ sau khi xóa trí nhớ hoặc khởi động lại.

**Giọng cho bình luận:** dùng ngay giọng mô phỏng Ông Ba đã chọn trên máy để tránh chờ dịch vụ online. Giọng local thành công thì không gọi Edge. Nếu local lỗi, chỉ chờ Edge tối đa 3 giây; không tạo thêm câu Gemini. Các phản ứng AI lúc tiệm vắng bình luận vẫn ưu tiên **Microsoft Nam Minh** qua [edge-tts](https://github.com/rany2/edge-tts), tốc độ **−10%**, cao độ **−12 Hz**, đúng cấu hình tạo 38 MP3 hiện có. Phần này cần Internet và Python có `edge-tts`, không dùng FPT.AI hoặc khóa dịch vụ giọng.

Bộ cảnh có **giọng mô phỏng Ông Ba trên máy**, được tạo từ một bản thu gốc của ông bằng [VieNeu v3 Turbo](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo). Giọng này dùng cho bình luận và làm dự phòng cho phản ứng tình huống; đây là giọng mô phỏng, không phải engine Nam Minh. Nó đọc nguyên văn câu AI, chạy offline và không có phí dịch vụ; bản CPU dùng tối đa hai luồng, còn bản CUDA dùng GPU NVIDIA có sẵn. Gemini vẫn cần mạng để nghĩ câu trả lời. Các bản thu có sẵn được giữ nguyên.

Máy hiện tại đã có giọng dự phòng. Trên máy Windows khác, cài một lần bằng **Python 3.12**:

```powershell
python -m pip install edge-tts
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-local-voice.ps1
```

Bộ cài chỉ tạo môi trường riêng trong `.runtime`, tải khoảng **637 MB model**, tổng môi trường khoảng **1,24 GB**. Nó không thay Python toàn máy. Sau khi cài, giọng dự phòng không tải thêm hoặc gửi câu đọc lên mạng. Thư mục này không đi kèm ZIP; cài riêng trên máy mới. Model công bố giấy phép Apache-2.0 trên trang tác giả.

**Tăng tốc cùng giọng bằng GPU NVIDIA có sẵn:** chế độ CUDA dùng đúng model VieNeu v3 Turbo FP32 và mẫu giọng đã chọn; giữ nguyên speaker embedding, toàn bộ mã tham chiếu và 38 MP3 gốc. Trên máy hiện tại, phép đo riêng phần tạo WAV cho câu 31–33 ký tự đạt khoảng **0,44–0,46 giây**. Số này chưa gồm Gemini nghĩ câu, chờ lượt hoặc phát tiếng trong LIVE Studio; kết quả tùy máy và độ dài câu. Chế độ GPU chỉ được bật sau khi kiểm tra tích hợp đạt. Nếu GPU không dùng được, bộ chạy tự chuyển về CPU để tiếp tục bằng cùng mẫu giọng.

Khi bật AI, model và mẫu giọng được nạp sẵn rồi dùng lại cho các bình luận. Trên máy này, khởi động bộ giọng CUDA mất khoảng 13 giây; sau đó ba bình luận mới trong Chrome đạt **1,9–2,1 giây từ lúc gửi đến lúc bắt đầu phát tiếng**, không dùng âm thanh lưu sẵn. Gemini mất 1,16–1,26 giây và tạo giọng mất 0,48–0,69 giây; cảnh 3D vẫn cập nhật tương đương trước khi tạo giọng. Đây là phép đo ngày 16/11/2026 trên GTX 1650 Ti, khi giọng đã sẵn sàng và không phải chờ câu trước; mạng Gemini, hàng chờ, lần nạp đầu hoặc CPU dự phòng có thể khiến lượt khác lâu hơn. Phần tạo giọng dùng GPU sẵn có, chạy offline và không có phí dịch vụ.

Trên máy Windows có NVIDIA CUDA, sau khi đã cài bộ giọng CPU, có thể chuẩn bị môi trường GPU riêng bằng:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-local-voice-cuda.ps1
```

Bộ cài CUDA dùng lại thư viện CPU đã cấu hình, tạo môi trường Python riêng và tải PyTorch CUDA khoảng **3,46 GB** cùng **14 tệp model đã ghim phiên bản/hash, khoảng 407 MB**. Các model CPU trùng khớp được dùng lại khi có thể. Script chuẩn bị model và xuất đúng mẫu giọng CPU; **không tự bật GPU hoặc thay cấu hình giọng đang chạy**. Sau khi có kết quả kiểm tra trên máy, cấu hình GPU mới được kích hoạt. Thông tin môi trường gốc được lưu trong `setup-metadata.json` của thư mục CUDA để có thể kiểm tra và cài lại. Khi chạy lại setup sau khi đã bật GPU, script dùng `cpuPython` trong cấu hình hoặc bản sao `.runtime/local-voice-before-cuda.json` để giữ đúng thư viện CPU gốc.

Phần online thử lại có giãn cách, luân phiên hai chế độ dữ liệu nhưng giữ nguyên giọng, tốc độ, cao độ và văn bản. Các bình luận đi thẳng đến giọng local; không có bước chờ online 10 giây. Với phản ứng tình huống khi không có bình luận, thời gian chờ online tối đa khoảng 10 giây khi giọng local đã sẵn sàng. Chỉ phát file online khi đã nhận đủ câu, có dấu kết thúc từ dịch vụ và các khung MP3 hoàn chỉnh. Giọng cục bộ được kiểm tra file WAV, thời lượng và âm thanh trước khi phát. Nếu cả hai cách đều lỗi, bộ cảnh dùng lại lời thoại gốc có sẵn và báo rõ câu AI mới chưa được đọc.

Bình luận được ưu tiên hơn lời kể tự động và lời nói phản ứng quà. Hình ảnh/điểm quà vẫn chạy ngay. Nếu đang tạo phản ứng tình huống, bình luận có thể hủy phản ứng đó để trả lời trước; sau khi có bình luận, phản ứng AI tự động nhường ít nhất 30 giây. Khi đang bận một câu trả lời, chỉ giữ bình luận mới nhất trong hàng chờ tối đa 15 giây, không phát dồn một hàng dài.

Nút **Đọc lại lời đáp** dùng đúng câu AI gần nhất, không gọi lại Gemini hoặc tăng số lượt AI trong ngày. Bảng điều khiển phân biệt Nam Minh và giọng mô phỏng trên máy. Thời gian lượt gần nhất và tổng lượt tạo giọng thành công trong phiên được ghi riêng; tổng này không phải số câu tạo cho một bình luận. Âm thanh dùng chung âm lượng và tự nhỏ nhạc nền khi nói. Lời đáp bình luận được ưu tiên trước lời nói phản ứng quà; hình ảnh và điểm quà vẫn chạy ngay. Bấm **Bật âm thanh** trên màn hình phát nếu trình duyệt chặn tự phát.

Bảng điều khiển tách thời gian **AI nghĩ** (Gemini tạo câu), **tạo giọng** (chuyển câu thành âm thanh) và **chờ lượt** (đợi câu trước hoặc khoảng cách giữa các lượt). Nhãn **Chuẩn bị lời đáp** đo thời gian máy chủ xử lý lượt đáp từ lúc nhận bình luận, gồm các bước chờ, nghĩ và chuẩn bị giọng; đó chưa phải thời điểm tiếng đã nghe được ở màn hình phát hay LIVE Studio. Thời gian thực tế còn phụ thuộc kết nối, độ dài câu, giọng sử dụng và tải CPU khi dựng cảnh; lần đầu có thể cần nạp giọng cục bộ.

Màn hình xem trước trong bảng điều khiển được giới hạn **10 hình/giây khi đang hiện**, **1 hình/giây khi ẩn** để giảm tải CPU cho giọng. Nguồn màn hình phát LIVE vẫn giữ **30 hình/giây**.

Bộ nhớ âm thanh giới hạn 40 tệp, hết hạn sau 20 phút và được kiểm tra trước khi dùng lại, kể cả sau khi khởi động máy chủ lại. Chỉ mục không lưu văn bản lời đáp; xóa trí nhớ AI sẽ xóa cả âm thanh và chỉ mục. Bộ nhớ này không đưa vào ZIP.

Gemini 3.1 Flash-Lite có [Free tier theo bảng giá Google](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite), với hạn mức tùy tài khoản. Để dùng miễn phí, dùng khóa của dự án Free tier và không bật thanh toán. Bộ cảnh không kiểm tra được gói thanh toán của khóa; giới hạn lượt trong ứng dụng chỉ hạn chế số yêu cầu, không phải hạn mức tiền của Google. Khi hết hạn mức/lỗi mạng, bộ cảnh tiếp tục bằng các MP3 có sẵn; không tự đổi sang mô hình trả phí. Bình luận được chọn cùng ngữ cảnh gần đây được gửi đến Google. Khi dùng Nam Minh, câu trả lời được gửi đến dịch vụ giọng Microsoft; khi dùng giọng dự phòng thì câu trả lời được đọc ngay trên máy.

- **Người dân đi lại thường xuyên:** 6 mẫu nhân vật, hai hướng, mặc định khoảng 4–6 giây có một lượt đi qua. Trong bảng điều khiển có công tắc và khoảng cách 3–15 giây.
- **Khách vừa vào xem:** khi TikFinity gửi lượt vào của một người, bộ cảnh tự cho nhân vật của họ đi qua, không cần bình luận, theo dõi hay tặng quà. Đầu là avatar và có bảng tên của chính người đó. Nhân vật chỉ xuất hiện sau khi tải được đúng ảnh; thiếu ảnh hoặc tải lỗi thì không dùng mặt của người khác hay ảnh mẫu để thay thế.
- Nút **Thử khách vừa vào** dùng avatar có nhãn DEMO. Chỉ số **Lượt vào đã nhận** tính dữ liệu lượt vào trong phiên, không phải số người đang xem và không cộng các lượt thử.

Đã có **cột 16 quà tương tác** theo ảnh, mỗi dòng gồm hình quà TikTok, tên quà, giá xu tham khảo và hành động ông Ba thực hiện. Đã gán sẵn theo ID quà từ danh mục TikFinity; có thể thử hoặc đổi quà trong bảng điều khiển. Xem toàn bộ cách gán trong [QUA-TUONG-TAC.md](QUA-TUONG-TAC.md).

- Cảnh 3D được dựng bằng mã: quầy bánh kẹo, đồ tạp hoá, cây cối và ông lão có chuyển động.
- **38 tệp MP3 tiếng Việt** đã có trong `public/audio`, gồm lời cảm ơn chia sẻ LIVE và phản ứng riêng cho đủ 16 loại tương tác. Lời thoại phát được khi không có mạng; đây là giọng tổng hợp nam với kịch bản có sẵn.
- **Nhạc nền vui tươi “Tiệm vui”**: bản nhạc không lời riêng cho bộ cảnh, dài khoảng 53 giây và phát lặp. Có đàn gảy, marimba và bộ gõ nhẹ; nhạc tự nhỏ xuống khi ông Ba nói. Bật/tắt và chỉnh **Âm lượng nhạc nền** trong mục **Nhịp sống của tiệm**. Nhạc chạy cục bộ, dùng chung nút tắt tiếng và dừng khi tạm nghỉ; màn hình xem trước không phát nhạc. Nếu Chrome chặn tự phát, bấm **Bấm để bật tiếng** một lần ở màn hình phát.
- Khi TikFinity gửi lượt **chia sẻ LIVE**, ông Ba vẫy tay và nói lời cảm ơn riêng; bảng thông báo hiển thị tên người chia sẻ. Tin nhận trùng có cùng mã sự kiện không phát lại lời cảm ơn.
- Bộ chạy dùng font tiếng Việt đóng kèm và chữ Unicode NFC để hiển thị dấu liền chữ trong hộp thoại.
- Gió làm rau, bánh, chai lọ và đồ đạc bay tứ tung. Bão cuốn cả quầy và ông Ba lên; hoạt cảnh kết thúc sẽ trả cảnh về vị trí ban đầu.
- Quà LIVE làm ông cầm điện thoại lên trước mặt. Quà Đàn ca làm ông ôm đàn và gảy nhạc.
- Chó chạy tới, sủa hai cặp “gâu gâu” bằng bản ghi chó thật, nâng chân sau lên từ từ, giữ tư thế tè rồi hạ chân trước khi rời đi. Người đi ngang có thể ném viên sỏi trúng mặt ông, với hiệu ứng va chạm hoạt hình.
- Tiếng chó lấy từ [bản ghi Labrador George của Broadbeer trên Wikimedia](https://commons.wikimedia.org/wiki/File:George_vuf_1996.ogg), được tác giả đưa vào public domain. Tệp WAV và thông tin nguồn nằm trong `public/sfx`, phát cục bộ không cần mạng.
- Quà Ngồi cùng đưa khách đến ngồi uống trà; đầu nhân vật dùng avatar của chính người tặng khi sự kiện TikFinity cung cấp ảnh. Nút thử dùng avatar **DEMO** được ghi rõ; nếu thiếu hoặc không tải được avatar thật, cảnh dùng hình đại diện mặc định.
- Ông lão nói ngẫu nhiên theo thiết lập và phản ứng với các sự kiện được hỗ trợ. Bình luận của người xem không tự được đọc nguyên văn thành tiếng.
- Bảng điều khiển cho phép chỉnh cài đặt và thử hiệu ứng; nút thử có tác động lên mọi màn hình cảnh đang mở, kể cả nguồn đã thêm vào LIVE Studio.
- Cài đặt và số liệu được lưu trong `.runtime/state.json`. Nút đặt lại trong bảng điều khiển xóa số liệu phiên theo chức năng hiển thị.

Bộ cảnh, mô hình 3D và lời thoại có sẵn chạy cục bộ sau khi giải nén. Kết nối phòng LIVE thật qua TikFinity vẫn cần mạng. Không cần cookie hoặc mật khẩu TikTok trong thư mục bộ cảnh.

## Dừng bộ cảnh

Chạy **DUNG-BO-CANH.cmd**. Tệp này chỉ dừng tiến trình Node mà trình khởi động đã ghi lại và xác minh đang chạy đúng `server.mjs` của thư mục này. Nếu máy chủ được mở thủ công bằng terminal, dùng **Ctrl+C** trong terminal đó. Đóng tab trình duyệt không dừng máy chủ.

Nhật ký khởi động nằm trong `.runtime/server.log` và `.runtime/server-error.log`. Nếu cổng 3210 đang được ứng dụng khác sử dụng, bộ khởi động sẽ báo lỗi; không tự dừng ứng dụng đang giữ cổng.

## Kiểm tra và mã nguồn

```powershell
node --test tests/*.test.mjs
python -m unittest discover -s tests -p "*_test.py"
node server.mjs
```

Bản chuẩn hóa sự kiện xử lý quà theo số lượng cuối chuỗi, loại trùng khi có mã sự kiện và hỗ trợ các trường cũ/mới của TikFinity. Điểm quà dùng metadata từ sự kiện, không phải tiền thực nhận.

Đã đạt **66 kiểm thử**, gồm đủ 16 ID quà → đúng hành động và hình, xử lý chuỗi/quà trùng, lưu cách gán và cấp tiệm, giữ điểm quà khi tạm nghỉ, dữ liệu avatar và khôi phục đồ đạc sau hiệu ứng, lịch phát bản ghi tiếng chó và hủy âm thanh khi đổi hiệu ứng. Có kiểm thử lượt vào qua WebSocket → màn hình trước mọi bình luận/quà, loại lượt trùng, ảnh đúng người và tách người thật với DEMO. Kết nối TikFinity Desktop, cảnh dọc và phát MP3 đã được kiểm tra cục bộ. **Việc nhận lượt vào cá nhân phụ thuộc dữ liệu TikFinity chuyển về; chưa xác nhận với phòng LIVE thật. Không thể nhận diện avatar từ số người xem tổng hợp hoặc lượt vào ẩn danh không có ảnh. Âm thanh đầu ra LIVE Studio cũng cần được xác nhận trên phiên LIVE của bạn**. Mọi thao tác phát sóng vẫn do bạn thực hiện trong LIVE Studio.

Nếu muốn tạo lại giọng, mã tùy chọn nằm ở `scripts/generate-voice.py`; không cần chạy mã này khi sử dụng 38 MP3 đã có. Bản nhạc nền có thể tạo lại bằng `node scripts/generate-background-music.mjs`; thông tin nằm trong `public/music/SOURCES.json`. Thư viện Three.js và font đi kèm giữ thông tin giấy phép trong `public/vendor` và `public/fonts`.

Để đóng gói lại mã nguồn và tài nguyên sau khi kiểm tra, chạy `powershell -File scripts/package.ps1`. Mặc định script tạo `Bo-LIVE-Tap-Hoa-Ong-Ba-v5.zip` trong thư mục làm việc cha; dùng `-Force` để thay thế một gói của chính bộ cảnh đã có. Nhật ký, trạng thái phiên và `node_modules` không được đưa vào gói.
