'use strict';

var util = require('util'),
	assert = require('assert');

var TarsStream = require('@tars/stream'),
	TarsClient = require('@tars/rpc').client,
	TarsConfigure = require('@tars/utils').Config;

var winston = require('winston'),
	common = require('winston/lib/winston/common');

var LogProxy = require('./LogFProxy');
var TarsDateFormat = require('../util/date-format');
var Formatter = require('../../lib/formatter');

function complete(callback, err) {
	if (typeof callback === 'function') {
		callback(err || null, !err);
	}
}

var TarsRemote = function(options) {
	var tarsConfig;

	options = options || {};
	winston.Transport.call(this, options);

	assert(options.tarsConfig || process.env.TARS_CONFIG, 'TARS_CONFIG is not in env and options.tarsConfig not defined');

	if (options.tarsConfig instanceof TarsConfigure) {
		tarsConfig = options.tarsConfig;
	} else if (typeof options.tarsConfig === 'string') {
		tarsConfig = new TarsConfigure();
		tarsConfig.parseFile(options.tarsConfig);
	} else if (process.env.TARS_CONFIG) {
		tarsConfig = new TarsConfigure();
		tarsConfig.parseFile(process.env.TARS_CONFIG);
	}

	assert(tarsConfig, 'options.tarsConfig not instanceof @tars/rpc.util.configure');
	assert(tarsConfig.get('tars.application.server.app') &&
		tarsConfig.get('tars.application.server.server'), 'app & server not found in configure file');

	this._logInfo = new LogProxy.tars.LogInfo();
	this._logInfo.appname = tarsConfig.get('tars.application.server.app');
	this._logInfo.servername = tarsConfig.get('tars.application.server.server');

	if (options.filename) {
		this._logInfo.sFilename = options.filename;
	}

	options.format = options.format || TarsDateFormat.LogByDay;
	if (typeof options.format === 'function') {
		options.format = new options.format;
	}
	assert(options.format.name === 'day' || options.format.name === 'hour' || options.format.name === 'minute',
		'options.format MUST be among [day|hour|minute]');

	this._logInfo.sFormat = options.format.logPattern;
	this._logInfo.sLogType = options.format.interval + options.format.name;

	if (tarsConfig.get('tars.application.enableset', 'n').toLowerCase() === 'y' &&
		tarsConfig.get('tars.application.setdivision', 'NULL') !== 'NULL') {
		this._logInfo.setdivision = tarsConfig.get('tars.application.setdivision');
	}

	if (typeof options.hasSufix === 'boolean') {
		this._logInfo.bHasSufix = options.hasSufix;
	}
	if (typeof options.hasAppNamePrefix === 'boolean') {
		this._logInfo.bHasAppNamePrefix = options.hasAppNamePrefix;
	}
	if (typeof options.concatStr === 'string') {
		this._logInfo.sConcatStr = options.concatStr;
	}
	if (typeof options.separ === 'string') {
		this._logInfo.sSepar = options.separ;
	}

	if (typeof options.tarsConfig === 'string') {
		TarsClient.initialize(options.tarsConfig);
	}

	if (typeof options.tarsLogServant === 'string') {
		this._client = TarsClient.stringToProxy(LogProxy.tars.LogProxy, options.tarsLogServant);
	} else {
		this._client = TarsClient.stringToProxy(LogProxy.tars.LogProxy,
			tarsConfig.get('tars.application.server.log', 'tars.tarslog.LogObj'));
	}

	this.options = {
		interval : typeof options.interval === 'number' && options.interval >= 0 ? options.interval : 500,
		bufferSize : typeof options.bufferSize === 'number' && options.bufferSize > 0 ? options.bufferSize : 10000,
		maxRetries : typeof options.maxRetries === 'number' && options.maxRetries >= 0 ? options.maxRetries : 2,
		retryInterval : typeof options.retryInterval === 'number' && options.retryInterval >= 0 ? options.retryInterval : 1000,
		prefix : options.prefix,
		formatter : options.formatter || Formatter.Detail({separ : this._logInfo.sSepar})
	};

	this._buffer = [];
	this._timerid = undefined;
	this._retryTimer = undefined;
	this._flushing = false;
	this._flushAgain = false;
	this._closeRequested = false;
	this._closed = false;
};

util.inherits(TarsRemote, winston.Transport);

TarsRemote.prototype.name = 'tarsRemote';

TarsRemote.prototype._emitError = function(err) {
	if (this.listenerCount('error') > 0) {
		this.emit('error', err);
	} else {
		this._lastError = err;
	}
};

TarsRemote.prototype._enqueue = function(entry) {
	if (this._buffer.length >= this.options.bufferSize) {
		var dropped = this._buffer.shift();
		complete(dropped.callback, new Error('remote log buffer is full'));
	}
	this._buffer.push(entry);
};

TarsRemote.prototype._scheduleFlush = function() {
	var ths = this;
	if (!this._timerid && !this._closed && this._buffer.length > 0) {
		this._timerid = setTimeout(function() {
			ths._timerid = undefined;
			ths._flush();
		}, this.options.interval || 1);
	}
};

TarsRemote.prototype.log = function(level, msg, meta, callback) {
	if (this._closed || this._closeRequested) {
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
	this._scheduleFlush();
};

TarsRemote.prototype._flush = function() {
	var ths = this;
	if (this._flushing) {
		this._flushAgain = true;
		return;
	}
	if (this._buffer.length === 0) {
		if (this._closeRequested) {
			this._disconnect();
		}
		return;
	}

	var entries = this._buffer;
	this._buffer = [];
	var buffer = new TarsStream.List(TarsStream.String);
	entries.forEach(function(entry) {
		buffer.push(entry.output);
	});

	this._flushing = true;
	this._sendBatch(entries, buffer, 0, function() {
		ths._flushing = false;
		if (ths._flushAgain || ths._buffer.length > 0) {
			ths._flushAgain = false;
			ths._scheduleFlush();
		}
		if (ths._closeRequested && !ths._flushing && ths._buffer.length === 0) {
			ths._disconnect();
			ths._closed = true;
		}
	});
};

TarsRemote.prototype._sendBatch = function(entries, buffer, attempt, done) {
	var ths = this;
	var result;
	try {
		result = this._client.loggerbyInfo(this._logInfo, buffer);
	} catch (err) {
		this._finishBatch(entries, buffer, attempt, err, done);
		return;
	}

	Promise.resolve(result).then(function() {
		entries.forEach(function(entry) {
			complete(entry.callback);
		});
		done();
	}, function(err) {
		ths._finishBatch(entries, buffer, attempt, err, done);
	});
};

TarsRemote.prototype._finishBatch = function(entries, buffer, attempt, err, done) {
	var ths = this;
	if (attempt < this.options.maxRetries && !this._closed) {
		this._retryTimer = setTimeout(function() {
			ths._retryTimer = undefined;
			ths._sendBatch(entries, buffer, attempt + 1, done);
		}, this.options.retryInterval * Math.pow(2, attempt));
		return;
	}

	entries.forEach(function(entry) {
		complete(entry.callback, err);
	});
	this._emitError(err);
	done();
};

TarsRemote.prototype._disconnect = function() {
	if (this._client && typeof this._client.disconnect === 'function') {
		this._client.disconnect();
	}
};

TarsRemote.prototype.close = function() {
	if (this._closed) {
		return;
	}

	this._closeRequested = true;
	if (this._timerid) {
		clearTimeout(this._timerid);
		this._timerid = undefined;
	}
	if (this._retryTimer && !this._flushing) {
		clearTimeout(this._retryTimer);
		this._retryTimer = undefined;
	}

	if (!this._flushing && this._buffer.length > 0) {
		this._flush();
	} else if (!this._flushing && this._buffer.length === 0) {
		this._disconnect();
	}

	if (!this._flushing && this._buffer.length === 0) {
		this._closed = true;
	}
};

TarsRemote.FORMAT = TarsDateFormat;

module.exports = winston.transports.TarsRemote = TarsRemote;
