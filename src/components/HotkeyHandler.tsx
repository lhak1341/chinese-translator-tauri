import { useHotkeyHandler, type HotkeyHandlerOptions } from '../hooks/useHotkeyHandler';

/** A component, so that a tab switch re-renders this and not the memoized tab around it. */
const HotkeyHandler: React.FC<HotkeyHandlerOptions> = (props) => {
  useHotkeyHandler(props);
  return null;
};

export default HotkeyHandler;
