"""One cancellation handle per execution, including cancellation during VM startup."""
from contextlib import contextmanager
from threading import BoundedSemaphore, Lock

# Per API process. Keep the permit until the synchronous worker actually exits.
_slots = BoundedSemaphore(2)


@contextmanager
def execution_slot():
    if not _slots.acquire(blocking=False):
        raise ValueError("Python sandboxes are busy. Try again shortly.")
    try:
        yield
    finally:
        _slots.release()


class ExecutionControl:
    def __init__(self):
        self._lock = Lock()
        self._stop = None
        self.cancelled = False

    def attach(self, stop):
        with self._lock:
            if not self.cancelled:
                self._stop = stop
                return
        stop()
        raise ValueError("Execution cancelled")

    def cancel(self):
        with self._lock:
            self.cancelled = True
            stop, self._stop = self._stop, None
        if stop:
            stop()
