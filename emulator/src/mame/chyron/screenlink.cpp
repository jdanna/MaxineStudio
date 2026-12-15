// license:BSD-3-Clause
// copyright-holders:Joey D'Anna

#include "emu.h"

#if !defined(__EMSCRIPTEN__) // the web page has the picture already, and no sockets or threads

#include "screenlink.h"

#include "osdfile.h"

#include <string>

screen_link::screen_link(int port)
	: m_thread(&screen_link::send, this, port)
{
}

screen_link::~screen_link()
{
	{
		std::lock_guard<std::mutex> const lock(m_mutex);
		m_closing = true;
	}
	m_changed.notify_all();
	m_thread.join();
}

void screen_link::submit(screen which, bitmap_rgb32 const &bitmap, int left, int top, int width, int height)
{
	m_converted.resize(size_t(width) * height);
	uint32_t *dest = m_converted.data();
	for (int y = 0; y < height; y++)
	{
		uint32_t const *const src = &bitmap.pix(top + y, left);
		for (int x = 0; x < width; x++)
			*dest++ = 0xff000000 | (src[x] & 0xff) << 16 | (src[x] & 0xff00) | (src[x] >> 16 & 0xff);
	}

	picture &p = m_pictures[which];
	if (p.last == m_converted)
		return;
	p.last.swap(m_converted);
	{
		std::lock_guard<std::mutex> const lock(m_mutex);
		p.waiting = p.last;
		p.width = width;
		p.height = height;
		p.ready = true;
	}
	m_changed.notify_all();
}

void screen_link::submit(status const &state)
{
	{
		std::lock_guard<std::mutex> const lock(m_mutex);
		if (state == m_status)
			return;
		m_status = state;
		m_status_ready = true;
	}
	m_changed.notify_all();
}

// Only this thread touches the socket, so the app can't hold the machine up
void screen_link::send(int port)
{
	osd_file::ptr socket;
	std::uint64_t size;
	bool failed = bool(osd_file::open("socket.127.0.0.1:" + std::to_string(port), OPEN_FLAG_WRITE, socket, size));

	auto const write = [&] (void const *from, size_t left)
	{
		uint8_t const *data = reinterpret_cast<uint8_t const *>(from);
		while (left && !failed)
		{
			std::uint32_t actual = 0;
			failed = bool(socket->write(data, 0, left, actual)) || !actual;
			data += actual;
			left -= actual;
		}
	};

	std::unique_lock<std::mutex> lock(m_mutex);
	while (!failed)
	{
		m_changed.wait(lock, [this] { return m_closing || !idle(); });
		if (m_closing)
			break;

		// Every message carries the status, so it has no need of its own if a picture is going
		m_status_ready = m_status_ready && !m_pictures[PROMPTS].ready && !m_pictures[SECOND].ready;
		for (int which = 0; which <= SCREENS; which++)
		{
			header head;
			if (which == STATUS ? !m_status_ready : !m_pictures[which].ready)
				continue;
			std::vector<uint32_t> const *pixels = nullptr;
			if (which == STATUS)
				m_status_ready = false;
			else
			{
				picture &p = m_pictures[which];
				p.sending.swap(p.waiting);
				p.ready = false;
				pixels = &p.sending;
				head.width = p.width;
				head.height = p.height;
				head.pixel_bytes = p.sending.size() * sizeof(uint32_t);
			}
			head.screen = which;
			head.state = m_status;
			lock.unlock();
			write(&head, sizeof(head));
			if (pixels)
				write(pixels->data(), head.pixel_bytes);
			lock.lock();
		}
	}
	m_failed = failed;
}

#endif // !__EMSCRIPTEN__
