/**
 * Tencent is pleased to support the open source community by making Tars available.
 *
 * Copyright (C) 2016THL A29 Limited, a Tencent company. All rights reserved.
 *
 * Licensed under the BSD 3-Clause License (the "License"); you may not use this file except
 * in compliance with the License. You may obtain a copy of the License at
 *
 * https://opensource.org/licenses/BSD-3-Clause
 *
 * Unless required by applicable law or agreed to in writing, software distributed
 * under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR
 * CONDITIONS OF ANY KIND, either express or implied. See the License for the
 * specific language governing permissions and limitations under the License.
 */

'use strict';

var path = require('path'),
	fs = require('fs'),
	assert = require('assert'),
	util = require('util');

var winston = require('winston'),
	common = require('winston/lib/winston/common');

var mkdirp = require('./util/mkdirp');
var Formatter = require('../lib/formatter');
var defaultMaxListeners = require('events').EventEmitter.defaultMaxListeners || 10;
var instances = {};

function complete(callback, err) {
	if (typeof callback === 'function') {
		callback(err || null, !err);
	}
}

var TarsBase = function (options) {
	options = options || {};
	assert(options.filename, 'Cannot log to file without filename');

	var instanceKey = path.resolve(options.filename);
	if (instances[instanceKey]) {
		instances[instanceKey].ref += 1;
		instances[instanceKey].obj.setMaxListeners(instances[instanceKey].ref * defaultMaxListeners);
		return instances[instanceKey].obj;
	}

	winston.Transport.call(this, options);

	this.filename = options.filename;
	this.options = {
		interval : typeof options.interval === 'number' && options.interval >= 0 ? options.interval : 5 * 1000,
		bufferSize : typeof options.bufferSize === 'number' && options.bufferSize > 0 ? options.bufferSize : 10000,
		formatter : options.formatter || Formatter.Detail(),
		prefix : options.prefix
	};

	this._opening = false;
	this._dirchecked = false;
	this._buffer = [];
	this._backpressured = false;
	this._draining = false;
	this._retryTimer = undefined;
	this._closed = false;

	this._orgname = this.filename;
	this._instanceKey = instanceKey;
	this._dirname = path.dirname(this.filename);
	this._extname = path.extname(this.filename);
	this._basename = path.basename(this.filename, this._extname);

	instances[this._instanceKey] = {ref : 1, obj : this};
};

util.inherits(TarsBase, winston.Transport);

TarsBase.prototype.name = 'tarsBase';

TarsBase.prototype.log = function (level, msg, meta, callback) {
	if (this._closed) {
		complete(callback, new Error('transport is closed'));
		return;
	}

	var output;
	try {
		output = common.log({
			level : level,
			message : msg,
			meta : meta,
			formatter : this.options.formatter,
			prefix : this.options.prefix
		}) + '\n';
	} catch (err) {
		this._emitError(err);
		complete(callback, err);
		return;
	}

	this._enqueue({output : output, callback : callback});
	this._getFileStream();
	this._drainBuffer();
};

TarsBase.prototype._write = function(data, callback) {
	var ths = this;
	var stream = this._stream;

	if (!stream) {
		this._enqueue({output : data, callback : callback});
		return false;
	}

	try {
		var canContinue = stream.write(data);
		complete(callback);

		if (!canContinue && !this._backpressured) {
			this._backpressured = true;
			stream.once('drain', function() {
				if (ths._stream === stream) {
					ths._backpressured = false;
					ths._drainBuffer();
					ths._armCloseTimer();
				}
			});
		}
	} catch (err) {
		complete(callback, err);
		this._handleStreamError(stream, err);
		return false;
	}

	this._armCloseTimer();
	return canContinue;
};

TarsBase.prototype._armCloseTimer = function() {
	var ths = this;
	if (!this._timerid && this.options.interval > 0) {
		this._timerid = setTimeout(function() {
			ths._timerid = undefined;
			if (!ths._backpressured && ths._buffer.length === 0) {
				ths._closeStream();
			}
		}, this.options.interval);
	}
};

TarsBase.prototype._enqueue = function(entry) {
	if (this._buffer.length >= this.options.bufferSize) {
		var dropped = this._buffer.shift();
		complete(dropped.callback, new Error('log buffer is full'));
	}
	this._buffer.push(entry);
};

TarsBase.prototype._drainBuffer = function() {
	if (!this._stream || this._backpressured || this._draining) {
		return;
	}

	this._draining = true;
	while (this._stream && !this._backpressured && this._buffer.length > 0) {
		var entry = this._buffer.shift();
		this._write(entry.output, entry.callback);
	}
	this._draining = false;
};

TarsBase.prototype._emitError = function(err) {
	if (this.listenerCount('error') > 0) {
		this.emit('error', err);
	} else {
		this._lastError = err;
	}
};

TarsBase.prototype._scheduleOpen = function() {
	var ths = this;
	if (!this._closed && this._buffer.length > 0 && !this._retryTimer) {
		this._retryTimer = setTimeout(function() {
			ths._retryTimer = undefined;
			ths._getFileStream();
		}, this.options.interval || 1);
	}
};

TarsBase.prototype._handleOpenError = function(err) {
	this._opening = false;
	this._emitError(err);
	this._scheduleOpen();
};

TarsBase.prototype._handleStreamError = function(stream, err) {
	if (this._stream === stream) {
		this._stream = undefined;
		this._backpressured = false;
	}
	this._emitError(err);
	this._scheduleOpen();
};

TarsBase.prototype._checkfile = function(cb) {
	this.emit('checkfile');
	fs.stat(this.filename, function(err) {
		if (err && err.code !== 'ENOENT') {
			cb(err);
			return;
		}
		cb();
	});
};

TarsBase.prototype._checkdir = function(cb) {
	var ths = this;
	if (this._dirchecked) {
		cb();
	} else {
		mkdirp(this._dirname, function(err) {
			ths._dirchecked = !err;
			cb(err);
		});
	}
};

TarsBase.prototype._getFileStream = function() {
	var ths = this;

	if (this._closed) {
		return false;
	}
	if (this._stream) {
		this._drainBuffer();
		return true;
	}
	if (this._opening) {
		return false;
	}

	this._opening = true;
	this._checkdir(function(err) {
		if (err) {
			ths._handleOpenError(err);
			return;
		}

		ths._checkfile(function(err) {
			if (err) {
				ths._handleOpenError(err);
				return;
			}

			setImmediate(function() {
				if (ths._closed) {
					ths._opening = false;
					return;
				}

				var stream = fs.createWriteStream(ths.filename, {flags : 'a'});
				ths._stream = stream;
				stream.on('error', function(err) {
					ths._handleStreamError(stream, err);
				});
				ths._opening = false;
				ths._drainBuffer();
			});
		});
	});

	return false;
};

TarsBase.prototype._closeStream = function() {
	if (this._stream) {
		var stream = this._stream;
		this._stream = undefined;
		this._backpressured = false;
		stream.removeAllListeners('error');
		stream.end(function() {
			stream.destroy();
		});
		this._scheduleOpen();
	}
};

TarsBase.prototype.close = function() {
	var instance = instances[this._instanceKey];
	if (instance && instance.ref > 1) {
		instance.ref -= 1;
		instance.obj.setMaxListeners(instance.ref * defaultMaxListeners);
		return;
	}

	if (instance) {
		delete instances[this._instanceKey];
	}
	this._closed = true;

	if (this._timerid) {
		clearTimeout(this._timerid);
		this._timerid = undefined;
	}
	if (this._retryTimer) {
		clearTimeout(this._retryTimer);
		this._retryTimer = undefined;
	}

	var pending = this._buffer;
	this._buffer = [];
	pending.forEach(function(entry) {
		complete(entry.callback, new Error('transport is closed'));
	});

	this._closeStream();
};

module.exports = winston.transports.TarsBase = TarsBase;
