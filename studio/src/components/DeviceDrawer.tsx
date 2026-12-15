import { Modal } from './Modal';
import { DevicePanel } from './DevicePanel';

interface DeviceDrawerProps {
  open: boolean;
  onClose: () => void;
  asleep: boolean;
  onWake: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleSlideshow: () => void;
  onOpenSettings: () => void;
}

/** Slide-over device preview for tablet/mobile widths where the rail is hidden. */
export function DeviceDrawer({
  open,
  onClose,
  asleep,
  onWake,
  onPrev,
  onNext,
  onToggleSlideshow,
  onOpenSettings,
}: DeviceDrawerProps) {
  return (
    <Modal open={open} onClose={onClose} labelledBy="device-drawer-title" className="modal--drawer">
      <DevicePanel
        variant="drawer"
        titleId="device-drawer-title"
        asleep={asleep}
        onWake={onWake}
        onPrev={onPrev}
        onNext={onNext}
        onToggleSlideshow={onToggleSlideshow}
        onOpenSettings={onOpenSettings}
        onClose={onClose}
      />
    </Modal>
  );
}
