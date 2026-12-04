import asyncio

from service.app import ConnectionManager


class SlowWebSocket:
    def __init__(self):
        self.sent_frames = []
        self.first_frame_started = asyncio.Event()
        self.release_first_frame = asyncio.Event()

    async def send_bytes(self, frame_data):
        self.sent_frames.append(frame_data)
        if len(self.sent_frames) == 1:
            self.first_frame_started.set()
            await self.release_first_frame.wait()


def test_slow_client_receives_latest_frame_without_backlog():
    async def run():
        manager = ConnectionManager()
        websocket = SlowWebSocket()
        manager.frames_connections["CAM-01"] = {websocket}

        manager.broadcast_frame(b"frame-1", "CAM-01")
        await asyncio.wait_for(websocket.first_frame_started.wait(), timeout=1)
        manager.broadcast_frame(b"frame-2", "CAM-01")
        manager.broadcast_frame(b"frame-3", "CAM-01")
        websocket.release_first_frame.set()

        sender = manager._frame_senders[websocket]
        await asyncio.wait_for(sender, timeout=1)
        return websocket.sent_frames

    assert asyncio.run(run()) == [b"frame-1", b"frame-3"]
