// license:BSD-3-Clause
// copyright-holders:Joey D'Anna
/***************************************************************************

    Sends frames of the Video and Key outputs to MAXINE! Studio, which
    encodes them, or passes them on live to other programs. One pixel is
    $KKRRGGBB, so each frame carries both outputs and they can't drift apart.

    A capture never drops a frame: the machine waits if the app falls behind.
    A live feed never makes the machine wait: it drops the frame instead, and
    puts a header on each one that says which it is. See docs/live-link.md.

***************************************************************************/

#ifndef MAME_CHYRON_FIELDCAPTURE_H
#define MAME_CHYRON_FIELDCAPTURE_H

#pragma once

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <thread>

class field_capture
{
public:
	static constexpr unsigned WIDTH = 720;
	static constexpr unsigned HEIGHT = 486;
	static constexpr size_t FRAME_BYTES = WIDTH * HEIGHT * sizeof(uint32_t);

	// What comes before each frame of a live feed, little-endian like the pixels
	struct header
	{
		char magic[4] = { 'M', 'X', 'V', 'F' };
		uint16_t version = 1;
		uint16_t header_bytes = sizeof(header);
		uint32_t pixel_bytes = FRAME_BYTES;
		uint16_t width = WIDTH;
		uint16_t height = HEIGHT;
		uint8_t gpi_closed = 0;     // a bit for each GPI input closed now, GPI 1 lowest
		uint8_t reserved[3] = {};
		uint32_t gpi_closures = 0;  // how many times any input has closed
		uint64_t frame = 0;         // counts every frame the machine makes, sent or not
		uint64_t machine_us = 0;    // the machine's own time
		uint64_t unix_us = 0;       // this computer's clock
	};

	explicit field_capture(int port, bool live = false);
	~field_capture(); // sends what's queued, then closes the connection

	// The next frame to fill. A capture waits if the app is behind, and a live feed gets nullptr.
	uint32_t *next_frame();
	void submit_frame();
	void submit_frame(header const &head); // for a live feed

	// The app has gone away, so frames now go nowhere
	bool failed() const { return m_failed; }

private:
	static constexpr unsigned FRAMES = 8; // about a quarter of a second
	static constexpr unsigned LIVE_FRAMES = 2; // waiting at most, so a live feed stays close to now

	uint32_t *slot(unsigned index) const { return &m_frames[(index % FRAMES) * WIDTH * HEIGHT]; }
	void send_frames(int port);

	bool const m_live;
	std::unique_ptr<uint32_t[]> m_frames;
	header m_headers[FRAMES];
	unsigned m_filled = 0, m_sent = 0; // counts, so filled - sent is how many wait
	bool m_closing = false;
	std::atomic<bool> m_failed{false};
	std::mutex m_mutex;
	std::condition_variable m_changed;
	std::thread m_thread;
};

static_assert(sizeof(field_capture::header) == 48);

#endif // MAME_CHYRON_FIELDCAPTURE_H
