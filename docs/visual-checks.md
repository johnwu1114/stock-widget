# 看實際畫面與量字寬

AGENTS.md〈看實際畫面與突變測試〉指到這裡：要截桌面畫面或量手機字寬時才需要讀。

## 桌面截圖

- 先用 Swift 的 `CGWindowListCopyWindowInfo` 列出視窗，找擁有者是 Übersicht、layer 為 -1、與主螢幕同大的那個視窗 id（2026-12-23 是 82292，Übersicht 重開後會變），再 `screencapture -x -o -l <id>`。
  - 整張直接縮小時，widget 會糊成一片白：要先用 `sips -c` 裁出 widget 區域再縮。
  - 存檔觸發熱重載後，要等 20–60 秒才有畫面。這段時間截到的是空白圖：裁切後的檔案小於約 100KB 就再等一下重拍。

## 手機排版量字寬

- 手機排版要量字寬時，用 `osascript -l JavaScript` 搭配 `$.NSFont.boldSystemFontOfSize(n)` 與 `$(text).sizeWithAttributes(dict).width`；JXA 叫不到 `NSAttributedString.alloc.initWithStringAttributes`。
