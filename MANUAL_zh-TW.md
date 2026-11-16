# xv6 排程器專題　使用說明書

**Beyond Round-Robin：在 xv6 中實作並評估 Priority、Lottery 與 MLFQ 排程器**

這份說明書給組員使用：從零開始裝好環境、確認可以執行、操作四種排程器、重現所有實驗、準備 demo，以及之後怎麼一起修改。技術細節（設計、每個檔案改了什麼）在英文的 `SCHEDULERS.md`，實驗結果和分析在 `report/Final_Report_xv6_Scheduling.pdf`。

---

## 1. 這個專案包含什麼

以 MIT 官方 xv6（`mit-pdos/xv6-riscv`，tag `xv6-riscv-rev5`）為基礎，加上：

| 項目 | 說明 |
|---|---|
| 四種排程器 | RR（xv6 原本的）、PRIORITY（優先權＋aging）、LOTTERY（彩券）、MLFQ（三層回饋佇列＋boost），編譯時選擇 |
| 時間記帳 | 每個行程的建立、第一次執行、結束時間，以及執行、等待、睡眠時間；同時用 tick 與 0.1 µs 精度的 time counter 記錄 |
| 4 個新系統呼叫 | `setpriority()`、`settickets()`、`getprocinfo()`、`getschedstat()` |
| 2 個新使用者程式 | `ps`（列出行程與排程資訊）、`schedtest`（9 種測試工作負載） |
| 自動化工具 | `tools/` 下的安裝、自我檢查、實驗、分析、demo 腳本 |
| 實驗數據與報告 | `results/`（原始數據）、`report/`（期末報告與圖表） |

### 目錄結構（只列出跟專題有關的部分）

```
xv6-riscv/
├── MANUAL_zh-TW.md        ← 本說明書
├── SCHEDULERS.md          ← 英文技術文件
├── Makefile               ← 加了 SCHEDULER 等參數
├── kernel/
│   ├── sched.h            ← 新增：策略、參數、共用的資料結構
│   ├── rand.c             ← 新增：亂數產生器（lottery 用）
│   ├── proc.c / proc.h    ← 排程器本體與記帳
│   ├── trap.c             ← timer tick 的處理
│   └── syscall.* sysproc.c
├── user/
│   ├── ps.c               ← 新增
│   └── schedtest.c        ← 新增
├── tools/
│   ├── setup.sh           ← 安裝所需套件
│   ├── selftest.py        ← 自我檢查（不到一分鐘）
│   ├── runexp.py          ← 跑完整實驗（約一小時）
│   ├── analyze.py         ← 由實驗數據畫圖、算數字
│   ├── demo.sh            ← demo 用
│   ├── quickcheck.py      ← 臨時跑幾個設定用
│   └── design_figure.py   ← 畫報告的架構圖
├── results/               ← 實驗原始數據（procs.csv、runs.csv、raw/*.log）
└── report/                ← 期末報告、圖表、產生報告的程式
```

---

## 2. 安裝環境

xv6 需要 RISC-V 的編譯器和 QEMU 模擬器，在 Linux 上最方便。**Windows 請用 WSL 2**（Windows 內建的 Linux 子系統）。

### 2.1 Windows：安裝 WSL 2 與 Ubuntu（只需做一次）

1. 以**系統管理員身分**開啟 PowerShell，執行：
   ```powershell
   wsl --install -d Ubuntu-24.04
   ```
2. 依提示重新開機。開機後會自動開啟 Ubuntu 視窗，設定一組 Linux 使用者名稱和密碼。
3. 之後從「開始」選單開啟 **Ubuntu 24.04**，就是 Linux 終端機。以下所有指令都在這個終端機裡執行。

> 已經有 Ubuntu（實體機或虛擬機）的話，直接從 2.2 開始。macOS 沒有實測過：可以用 Homebrew 安裝 `riscv64-elf-gcc` 和 `qemu`（Makefile 會自動找到 `riscv64-elf-` 開頭的工具鏈），但 `tools/setup.sh` 不支援。

### 2.2 解壓縮專案

把收到的 `xv6-sched-project-*.zip` 放到 Linux 的家目錄裡解壓縮。**建議放在 Linux 的家目錄（`~`），不要放在 `/mnt/c/...`**：放在 Windows 磁碟上也能跑，但編譯會慢很多。

```bash
sudo apt-get update && sudo apt-get install -y unzip
cp /mnt/c/Users/<你的Windows帳號>/Downloads/xv6-sched-project-*.zip ~
cd ~
unzip xv6-sched-project-*.zip
cd xv6-sched-project
```

### 2.3 安裝套件

```bash
bash tools/setup.sh            # 編譯和執行 xv6 所需（必裝）
bash tools/setup.sh --all      # 另外加上跑分析和產生報告所需的套件
```

| 選項 | 安裝內容 | 什麼時候需要 |
|---|---|---|
| （不加） | riscv64 gcc、QEMU、make、bc、perl、python3、git | 一定要 |
| `--analysis` | pandas、matplotlib | 要用 `tools/analyze.py` 畫圖時 |
| `--report` | Node.js、docx 套件、LibreOffice | 要重新產生期末報告時 |
| `--all` | 以上全部 | |

需要輸入一次 Linux 密碼（sudo）。整個安裝約 5–10 分鐘，視網路速度而定。

### 2.4 自我檢查

```bash
python3 tools/selftest.py
```

會依序編譯、開機、測試四種排程器，正常的輸出像這樣（不到一分鐘）：

```
RR        PASS (5 s, one unit of work = 71 ms)
PRIORITY  PASS (5 s, one unit of work = 71 ms)
LOTTERY   PASS (5 s, one unit of work = 75 ms)
MLFQ      PASS (5 s, one unit of work = 77 ms)

All four schedulers work.  One unit of schedtest work takes 73 ms here
```

四個都是 PASS 就代表環境沒問題。最後一行的「one unit of work」是這台電腦跑一單位測試工作的時間，報告的實驗量到的是約 77 ms；差太多時程式會提示如何調整（見第 9 節）。

其他選項：`--cpus 3` 改在 3 顆 CPU 上測；`--usertests` 另外跑 xv6 官方的完整測試（每種排程器約 5 分鐘）。

---

## 3. 編譯與啟動 xv6

### 3.1 選擇排程器

```bash
make qemu                        # RR（xv6 原本的排程器，預設）
make qemu SCHEDULER=PRIORITY     # 優先權 + aging
make qemu SCHEDULER=LOTTERY      # 彩券
make qemu SCHEDULER=MLFQ         # 多層回饋佇列
```

開機後會看到這兩行，確認現在用的是哪一種排程器：

```
xv6 kernel is booting
scheduler: MLFQ, tick = 1000000 cycles
```

換成別種排程器時**不需要 `make clean`**，Makefile 會自動重新編譯 kernel。

### 3.2 可調整的參數

| 參數 | 預設 | 意義 |
|---|---|---|
| `SCHEDULER` | `RR` | `RR`、`PRIORITY`、`LOTTERY`、`MLFQ` |
| `CPUS` | `3` | 模擬幾顆 CPU；比較策略時建議用 `CPUS=1` |
| `TICKCYCLES` | `1000000` | 一個 tick 的長度（time counter 是 10 MHz，所以是 0.1 秒）；`100000` 是 10 ms |
| `BOOSTTICKS` | `20` | MLFQ：每幾個 tick 把所有行程拉回最上層；`0` 表示不 boost |
| `MLFQQUANTA` | `"1 2 4"` | MLFQ 三層各自的 quantum（單位 tick） |
| `MLFQSTRICT` | `1` | MLFQ 降級規則：`1` 是我們改良的版本（累計每層用掉的 CPU 時間）；`0` 是教科書原版（可被鑽漏洞） |
| `AGINGTICKS` | `5` | PRIORITY：等幾個 tick 就升一級；`0` 表示關掉 aging |

例：

```bash
make qemu SCHEDULER=MLFQ CPUS=1 BOOSTTICKS=40 MLFQQUANTA="2 4 8"
make qemu SCHEDULER=PRIORITY CPUS=1 AGINGTICKS=0
```

### 3.3 操作 QEMU

| 動作 | 按鍵 |
|---|---|
| 離開 QEMU | 先按 **Ctrl-A**，放開後再按 **X** |
| 印出行程表（kernel 直接印，不必等排程） | **Ctrl-P** |

Ctrl-P 的欄位：

```
pid state  prio/e tkts lvl run cpu_ms wait sleep nsch name
```

`prio/e` 是基本／有效優先權，`tkts` 是彩券數，`lvl` 是 MLFQ 層級；`run`、`wait`、`sleep` 是 tick 數；`cpu_ms` 是用 time counter 量的實際 CPU 時間（毫秒）；`nsch` 是被排到的次數。

---

## 4. 在 xv6 裡使用的指令

### 4.1 `ps`

```
$ ps
scheduler MLFQ   cpus 1   uptime 214 ticks   runnable 2
PID  PPID  NAME      STATE   PRI EPRI TKTS  LVL CTIME  RESP  RUN   CPUms  WAIT  SLEEP  NSCHED
```

| 欄位 | 意義 |
|---|---|
| PRI / EPRI | 基本優先權／aging 後的有效優先權（0 最高、20 最低） |
| TKTS | 彩券數 |
| LVL | MLFQ 層級（0 是最上層） |
| CTIME | 建立時的 tick |
| RESP | 回應時間：第一次執行 − 建立（tick） |
| RUN / WAIT / SLEEP | 執行／等待（可執行但沒輪到）／睡眠的 tick 數 |
| CPUms | 用 time counter 量的實際 CPU 時間（毫秒） |
| NSCHED | 被排程器選中的次數 |

`ps -a` 也會列出還在建立中的行程。注意：在單顆 CPU 上跑大量運算時，`ps` 本身也要搶得到 CPU 才能執行，這時改用 **Ctrl-P**。

### 4.2 `schedtest`：測試工作負載

```
schedtest [-c] <工作負載> [行程數] [工作量]
```

**固定工作量**（第三個參數是每個子行程的工作單位數，一單位約 0.075 秒 CPU）：

| 工作負載 | 內容 | 用來看 |
|---|---|---|
| `cpu` | 全部是 CPU-bound（一直運算） | turnaround、回應時間 |
| `io` | 全部是 I/O-bound（算約 4 ms 後 `pause(1)` 睡一個 tick） | 互動程式的表現 |
| `mix` | 一半 CPU-bound、一半 I/O-bound | 排程器能否區分兩者 |
| `trace` | CPU-bound，並印出每個子行程的進度 | demo 時看交錯執行 |

**固定時間**（第三個參數是跑幾個 tick；所有子行程同時結束，所以拿到多少 CPU 完全由排程器決定）：

| 工作負載 | 內容 | 用來看 |
|---|---|---|
| `fair` | 子行程條件完全相同 | 短時間的公平性（Jain index） |
| `lottery` | 子行程的票數是 1:2:3:… | 按比例分配 |
| `prio` | 子行程優先權平均分佈在 0–20 | 飢餓與 aging |
| `game` | 一半 CPU-bound，一半是「作弊」行程（每次只算約 1/4 tick 就睡到下一個 tick，讓 tick 取樣抓不到） | MLFQ 降級規則能否被鑽漏洞 |
| `phase` | 一半先運算後變成互動程式 | MLFQ boost 的效果 |

例：

```bash
schedtest mix 6 4          # 6 個子行程（3 運算 + 3 互動），每個 4 單位工作
schedtest lottery 4 100    # 4 個子行程，票數 10/20/30/40，跑 100 ticks
schedtest prio 4 60        # 4 個子行程，優先權 0/6/13/20，跑 60 ticks
schedtest game 6 60 &      # 放到背景執行，期間可以按 Ctrl-P 觀察
```

輸出先是每個子行程一列（tick 為單位的時間，加上依 time counter 算的 CPU 比例 `SHARE%`），接著是平均 turnaround、等待時間、回應時間、喚醒延遲（毫秒）、Jain fairness index，以及排程決策的平均成本。加上 `-c` 會再多印出以 `@P,`、`@S,` 開頭的機器可讀行，`tools/runexp.py` 就是讀這些行。

---

## 5. 自己寫測試程式

新的系統呼叫都宣告在 `user/user.h`，資料結構在 `kernel/sched.h`：

```c
int setpriority(int pid, int priority);   // 0..20，pid 0 表示自己；回傳舊值
int settickets(int pid, int tickets);     // >= 1，pid 0 表示自己；回傳舊值
int getprocinfo(struct procinfo *buf, int nmax);  // 所有行程的資訊，回傳筆數
int getschedstat(struct schedstat *st);           // 策略、參數、排程統計
```

範例 `user/mytest.c`：

```c
#include "kernel/types.h"
#include "kernel/sched.h"
#include "user/user.h"

int
main(void)
{
  struct schedstat st;

  getschedstat(&st);
  printf("scheduler %s, tick %d cycles\n", st.name, st.tick_cycles);
  settickets(0, 50);          // 把自己的彩券改成 50 張
  exit(0);
}
```

接著在 `Makefile` 的 `UPROGS=` 清單加一行 `$U/_mytest\`，`make qemu` 之後就能在 xv6 裡執行 `mytest`。

---

## 6. 重現實驗、重新畫圖、重新產生報告

### 6.1 跑完整實驗（約一小時）

```bash
python3 tools/runexp.py --list        # 列出所有實驗
python3 tools/runexp.py               # 全部（129 次開機，約 80 分鐘）
python3 tools/runexp.py boost game    # 只跑其中幾個
```

結果**附加**寫入 `results/procs.csv`（每個子行程一列）、`results/runs.csv`（每次執行一列），每次開機的完整輸出存在 `results/raw/`。要從頭重跑，先把舊的 `results/` 移走或刪掉。

注意：
- 跑實驗時電腦不要做其他耗 CPU 的事。QEMU 的時間跟著主機時鐘走，主機變慢，量到的時間也會變。
- 一次只跑一個 `runexp.py`。

### 6.2 畫圖與計算數字

```bash
python3 tools/analyze.py        # 讀 results/，輸出 report/figures/*.png 和 numbers.json
python3 tools/design_figure.py  # 報告的架構圖
```

### 6.3 產生期末報告

```bash
bash report/build.sh            # 產生 report/Final_Report_xv6_Scheduling.docx 和 .pdf，並印出頁數
```

報告裡的所有數字都是從 `report/figures/numbers.json` 自動填入的，數據更新後重新執行一次即可。姓名學號、repo 連結等需要手動填的地方，請在 `report/build_report.js` 裡修改（搜尋 `[Member` 和 `[repository URL]`），或直接編輯產生出來的 .docx。

---

## 7. Demo

```bash
bash tools/demo.sh build        # 事先把 demo 用的 6 個 kernel 全部編好（只需一次）
bash tools/demo.sh list         # 列出每個 kernel 和要輸入的指令
bash tools/demo.sh run LOTTERY  # 用 1 顆 CPU 開機（Ctrl-A X 離開）
```

| kernel 名稱 | 在 xv6 裡輸入 | 要讓觀眾看到的 |
|---|---|---|
| `LOTTERY` | `schedtest lottery 4 100 &`，然後按幾次 Ctrl-P | `run` 和 `cpu_ms` 大約依 1:2:3:4 增長 |
| `PRIORITY-noaging` | `schedtest prio 4 60` | 三個低優先權行程完全跑不到（SHARE 0%） |
| `PRIORITY-aging2` | `schedtest prio 4 60` | 低優先權行程約在第 11、25、40 個 tick 才第一次執行 |
| `RR` | `schedtest mix 6 4` | 記下 `wakeup latency`（約 130 ms） |
| `MLFQ` | `schedtest mix 6 4` | 同一行約 26 ms，比 RR 快約 5 倍 |
| `MLFQ-oldrule` | `schedtest game 6 60 &`，然後按 Ctrl-P | gamer 在第 0 層、`run` 是 0 tick，`cpu_ms` 卻比 CPU-bound 行程還多 |

接著在 `MLFQ` kernel 上再跑一次 `schedtest game 6 60`，比較 CPU-bound 行程拿到的 CPU 比例（原版規則約 41%，改良後約 54%，公平值是 50%）。

小提醒：
- 一次只開一個 QEMU，同時開兩個會互搶主機 CPU，數字會偏掉。
- Lottery 是隨機的，每次結果略有不同，屬正常現象，報告第 5.2 節量的就是這個變異。

---

## 8. 用 Git 一起修改

專案是一個完整的 git repository（分支 `sched-project`），歷史紀錄都在裡面：

```bash
git config --global user.name  "你的名字"
git config --global user.email "你的信箱"
git log --oneline               # 看修改紀錄
git diff xv6-riscv-rev5 -- kernel user Makefile   # 看我們相對於官方 xv6 改了什麼
```

修改後 commit，再用以下任一方式交換：

1. **GitHub（建議）**：建一個私人 repository，`git remote add origin <網址>`，然後 `git push -u origin sched-project`。
2. **不用網路服務**：`git bundle create mywork.bundle sched-project`，把 `mywork.bundle` 傳給對方，對方執行 `git pull mywork.bundle sched-project`。

修改 kernel 後，請至少跑一次 `python3 tools/selftest.py --usertests`，確認四種排程器都還能通過 xv6 的官方測試。

---

## 9. 常見問題

**`make` 出現 `Couldn't find a riscv64 version of GCC/binutils`**
還沒裝工具鏈，執行 `bash tools/setup.sh`。

**執行腳本出現 `bad interpreter` 或 `$'\r': command not found`**
檔案被轉成了 Windows 的 CRLF 換行（通常是在 Windows 上用 git 或編輯器開過）。修正：
```bash
sed -i 's/\r$//' tools/*.sh report/build.sh
```
專案的 `.gitattributes` 已經要求這些檔案維持 LF，用 git clone 的話不會發生。

**`Permission denied`**
解壓縮時遺失了執行權限。改用 `bash 檔名` 或 `python3 檔名` 執行即可，說明書裡的指令都是這樣寫的。

**用腳本把指令餵給 `make qemu` 沒有反應**
`make` 會吃掉標準輸入。要自動化操作請直接呼叫 `qemu-system-riscv64`，或用 `tools/runexp.py`、`tools/quickcheck.py`。

**按 Ctrl-A X 沒有離開 QEMU**
先按住 Ctrl 再按 A，**放開**之後再按 X（不要按著 Ctrl）。

**自我檢查顯示的「one unit of work」跟 77 ms 差很多**
每台電腦跑 QEMU 的速度不同。功能完全不受影響，只是實驗的絕對時間會不一樣。想讓實驗時間跟報告接近，依程式提示的比例調整 `user/schedtest.c` 裡的 `SPIN`。

**跟報告的數字對不上**
QEMU 的時間跟著主機走，換台電腦一定會有幾 % 到十幾 % 的差異；同一台電腦大多數開機的速度差在 10% 以內，但偶爾會有一次慢上 30% 左右（報告第 4 節）。比較策略時要看相對大小，不要看絕對值。

**放在 `/mnt/c/...` 底下很慢**
這是 WSL 存取 Windows 磁碟的限制。把專案搬到 Linux 家目錄（`~`）即可。
