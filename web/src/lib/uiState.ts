// 화면 밖(main.tsx의 서비스 워커 처리)에서 알아야 하는 화면 상태
export const uiState = {
  /** 모달이 열려 있으면 새 버전 새로고침을 미룬다 */
  modalOpen: false,
  /** Claude에게 떠넘기기 명령창에 쓰던 글이 있으면 새 버전 새로고침을 미룬다(글이 사라지지 않게) */
  draftTyping: false,
};

/** 지금 새로고침해도 되는지 (모달이 닫혀 있고 쓰던 글이 없을 때) */
export function canReloadNow(): boolean {
  return !uiState.modalOpen && !uiState.draftTyping;
}
